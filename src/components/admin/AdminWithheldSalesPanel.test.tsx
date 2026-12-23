// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { WithheldSalesRow } from "@/lib/admin-withheld-sales";
import { AdminWithheldSalesPanel } from "./AdminWithheldSalesPanel";

const apiRequest = vi.hoisted(() => vi.fn());
vi.mock("@/lib/client-api-core", () => ({ apiRequest }));

afterEach(cleanup);

function renderPanel() {
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <AdminWithheldSalesPanel />
    </QueryClientProvider>,
  );
}

it("affiche une ligne par source et par motif, avec un lien vers chaque annonce", async () => {
  const row: WithheldSalesRow = {
    key: "vench:insufficient_listing",
    source: "Vench",
    collected: "05/11/2026 14:30",
    reason: "Annonce trop incomplète",
    hidden: 0,
    refused: 12,
    change: "+3 refusées",
    urls: ["https://example.test/annonce/1"],
  };
  apiRequest.mockResolvedValue({ rows: [row] });
  renderPanel();

  const line = (await screen.findByText("Annonce trop incomplète")).closest("tr");
  expect(line?.textContent).toBe("Vench05/11/2026 14:30Annonce trop incomplète012+3 refusées1");
  expect(
    screen
      .getByRole("link", { name: "Annonce 1 : Vench, Annonce trop incomplète" })
      .getAttribute("href"),
  ).toBe("https://example.test/annonce/1");
});

it("dit quand les comptes sont indisponibles, sans les confondre avec zéro", async () => {
  apiRequest.mockRejectedValue(new Error("panne"));
  renderPanel();

  expect((await screen.findByRole("alert")).textContent).toContain("Comptes indisponibles");
  expect(screen.queryByText(/Aucune vente masquée/)).toBeNull();
});

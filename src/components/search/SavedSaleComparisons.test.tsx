// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ sets: vi.fn() }));
vi.mock("@/lib/client-api", () => ({
  fetchSaleAnalysisSets: api.sets,
  createSaleAnalysisSet: vi.fn(),
  deleteSaleAnalysisSet: vi.fn(),
  disableSaleComparisonShare: vi.fn(),
  enableSaleComparisonShare: vi.fn(),
}));

import { SavedSaleComparisons } from "./SavedSaleComparisons";

afterEach(cleanup);

it("restaure une sauvegarde avec la date de ses faits, pas celle de sa dernière mise à jour", async () => {
  const id = "7d335032-e935-4550-9347-ed22b0f63449";
  const capturedAt = "2026-12-01T10:00:00.000Z";
  api.sets.mockResolvedValue({
    sets: [
      {
        id: "set-1",
        name: "Ma sélection",
        analysis_kind: "comparison",
        summary_snapshot: { version: 1, capturedAt, items: [{ id, startingPriceEur: 90_000 }] },
        updated_at: "2026-12-15T10:00:00.000Z",
        sharing: { enabled: false, sharedAt: null, expiresAt: null },
      },
    ],
    limit: 1,
    itemLimit: 3,
  });
  const onRestore = vi.fn();
  render(
    <QueryClientProvider client={new QueryClient()}>
      <SavedSaleComparisons items={[]} returnTo="/sales" userId="user-1" onRestore={onRestore} />
    </QueryClientProvider>,
  );
  expect(await screen.findByText(/^1 bien · mise à jour le/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Restaurer" }));
  expect(onRestore).toHaveBeenCalledWith([
    expect.objectContaining({ id, startingPriceEur: 90_000, savedAt: capturedAt }),
  ]);
});

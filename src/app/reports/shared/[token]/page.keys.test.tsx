// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ report: vi.fn() }));
vi.mock("@/lib/property-reports", () => ({ getSharedPropertyReport: mocks.report }));

import SharedReportPage from "./page";

afterEach(cleanup);

it("affiche deux lignes au même texte sans clé en double", async () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  const sold = { date: "2024-03-01", totalPriceEur: 100_000 };
  mocks.report.mockResolvedValue({
    title: "Rapport",
    updatedAt: "2026-12-20",
    sharedAt: null,
    sale: { startingPrice: 80_000 },
    analysis: {
      marketComparablesAnalysis: {
        available: true,
        addressHistory: [sold, sold],
        nextActions: ["Relire", "Relire"],
      },
    },
    sourceTrace: [],
    limitations: [],
  });

  render(await SharedReportPage({ params: Promise.resolve({ token: "test" }) }));

  expect(screen.getAllByText("Relire")).toHaveLength(2);
  expect(screen.getAllByText(/2024 · Bien · 100/)).toHaveLength(2);
  const duplicates = error.mock.calls.filter(([message]) => /same key/.test(String(message)));
  error.mockRestore();
  expect(duplicates).toEqual([]);
});

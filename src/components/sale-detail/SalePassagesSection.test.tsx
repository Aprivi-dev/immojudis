// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SalePassagesSection } from "./SalePassagesSection";
import { ClosedForSaleProvider } from "./UnlockCallToAction";

const mocks = vi.hoisted(() => ({ fetchSalePassages: vi.fn() }));
vi.mock("@/lib/client-api", () => ({ fetchSalePassages: mocks.fetchSalePassages }));

afterEach(cleanup);

/** La section affiche d'abord son chargement : on attend l'historique lui-même. */
async function loadedSection() {
  await screen.findByRole("region", { name: "Historique de la vente" });
  await waitFor(() =>
    expect(screen.getByRole("region").textContent).not.toContain("Chargement de l’historique"),
  );
  return screen.getByRole("region");
}

function renderSection(enabled = true) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <SalePassagesSection saleId="sale-1" startingPrice={188000} enabled={enabled} />
    </QueryClientProvider>,
  );
}

describe("SalePassagesSection", () => {
  it("shows the earlier passages and changes to an Analyse member", async () => {
    mocks.fetchSalePassages.mockResolvedValue({
      access: "full",
      timeline: [
        {
          kind: "first_seen",
          previous: null,
          value: null,
          observedAt: "2026-09-20T10:00:00Z",
          backfilled: false,
        },
        {
          kind: "starting_price_changed",
          previous: 200000,
          value: 188000,
          observedAt: "2026-10-01T10:00:00Z",
          backfilled: false,
        },
      ],
      previousPassages: [
        { saleDate: "2026-09-16T07:00:00Z", startingPriceEur: 170000, status: null },
      ],
      summary: { previousPassageCount: 1, priceChangePct: -6, postponementCount: 0 },
    });
    renderSection();
    const section = await loadedSection();
    expect(section.textContent).toContain("Ce bien est déjà passé aux enchères.");
    expect(section.textContent).toContain("La mise à prix a baissé de 6 %.");
    expect(section.textContent).toContain("Audience du 16 septembre 2026");
    expect(section.textContent).toContain("Mise à prix baissée");
  });

  it("only tells a free account the block is closed: no fact, date, amount nor count", async () => {
    mocks.fetchSalePassages.mockResolvedValue({
      access: "teaser",
      summary: { previousPassageCount: 2, postponementCount: 3, priceDropped: true },
    });
    renderSection();
    const section = await loadedSection();
    expect(section.textContent).toBe("Historique de la venteFermé pour cette vente.");
    expect(section.textContent).not.toMatch(/septembre|€|%|\d|passage|report/);
    expect(screen.queryByRole("link", { name: /offre Analyse/ })).toBeNull();
  });

  it("shows the closed block for a single postponement too, without saying so", async () => {
    mocks.fetchSalePassages.mockResolvedValue({
      access: "teaser",
      summary: { previousPassageCount: 0, postponementCount: 1, priceDropped: false },
    });
    renderSection();
    const section = await loadedSection();
    expect(section.textContent).toBe("Historique de la venteFermé pour cette vente.");
    expect(screen.queryByText("1 report")).toBeNull();
  });

  it("shows the closed block when the price drop is the only fact, without saying so", async () => {
    mocks.fetchSalePassages.mockResolvedValue({
      access: "teaser",
      summary: { previousPassageCount: 0, postponementCount: 0, priceDropped: true },
    });
    renderSection();
    expect((await loadedSection()).textContent).not.toContain("baissée");
  });

  it("links the line to the unlock card when the page has it", async () => {
    mocks.fetchSalePassages.mockResolvedValue({
      access: "teaser",
      summary: { previousPassageCount: 1, postponementCount: 0, priceDropped: false },
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <ClosedForSaleProvider value={{ linked: true }}>
          <SalePassagesSection saleId="sale-1" startingPrice={null} enabled />
        </ClosedForSaleProvider>
      </QueryClientProvider>,
    );
    expect((await loadedSection()).textContent).not.toContain("passage en vente");
    expect(screen.getByRole("link", { name: "Voir comment l’ouvrir" }).getAttribute("href")).toBe(
      "#debloquer",
    );
  });

  it("stays hidden for a free account when there is nothing to tell, and without a session", async () => {
    mocks.fetchSalePassages.mockResolvedValue({
      access: "teaser",
      summary: { previousPassageCount: 0, postponementCount: 0, priceDropped: false },
    });
    const { container } = renderSection();
    await vi.waitFor(() => expect(mocks.fetchSalePassages).toHaveBeenCalled());
    await waitFor(() => expect(container.textContent).toBe(""));
    cleanup();
    mocks.fetchSalePassages.mockClear();
    renderSection(false);
    expect(mocks.fetchSalePassages).not.toHaveBeenCalled();
  });

  it("reserves the place and says that the history is loading", () => {
    mocks.fetchSalePassages.mockReturnValue(new Promise(() => {}));
    renderSection();
    const section = screen.getByRole("region", { name: "Historique de la vente" });
    expect(section.getAttribute("aria-busy")).toBe("true");
    expect(section.className).toContain("placeholder");
    expect(screen.getByRole("status").textContent).toBe("Chargement de l’historique…");
  });

  it("says when the history could not be loaded and offers to try again", async () => {
    mocks.fetchSalePassages.mockReset();
    mocks.fetchSalePassages.mockRejectedValueOnce(new Error("réseau"));
    renderSection();
    expect((await screen.findByRole("alert")).textContent).toBe(
      "L’historique de la vente n’a pas pu être chargé.",
    );
    mocks.fetchSalePassages.mockResolvedValueOnce({
      access: "full",
      timeline: [],
      previousPassages: [],
      summary: { previousPassageCount: 0, postponementCount: 0, priceDropped: false },
    });
    fireEvent.click(screen.getByRole("button", { name: "Réessayer" }));
    await waitFor(() =>
      expect(screen.getByRole("region").textContent).toContain("Aucun passage précédent"),
    );
    expect(mocks.fetchSalePassages).toHaveBeenCalledTimes(2);
  });
});

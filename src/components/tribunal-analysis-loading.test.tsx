// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildTribunalJudicialActivityDirectory } from "@/lib/tribunal-judicial-activity-directory";

/** Les fichiers réservés à l'offre Analyse, que /tribunaux ne charge qu'avec les requêtes. */
const PRICES = "@/lib/adjudication-price-statistics-client";
const BAROMETER = "@/components/AdjudicationBarometer";
const DIRECTORY = "@/lib/tribunal-judicial-activity-directory-client";

const mocks = vi.hoisted(() => ({ useAuth: vi.fn(), fetchPlan: vi.fn() }));
vi.mock("@/hooks/use-auth", () => ({ useAuth: mocks.useAuth }));
vi.mock("@/lib/client-billing", () => ({
  fetchAccessPlan: mocks.fetchPlan,
  fetchBillingOffer: () => new Promise(() => undefined),
}));
vi.mock("@/components/CourtAuctionSummaryTable", () => ({ CourtAuctionSummaryTable: () => null }));
vi.mock("@/components/BillingActions", () => ({ BillingActions: () => null }));

const directory = buildTribunalJudicialActivityDirectory({
  courts: [{ code: "paris", name: "TJ Paris", judicialRegion: "Paris" }],
  sales: [],
  asOf: new Date("2026-08-20T12:00:00.000Z"),
  historyMonths: 36,
});
const modules: Record<string, object> = {
  [PRICES]: { fetchAdjudicationPriceStatisticsDirectory: async () => ({}) },
  [BAROMETER]: { AdjudicationBarometer: () => <p>Baromètre affiché</p> },
  [DIRECTORY]: { fetchTribunalJudicialActivityDirectory: async () => directory },
};

let loaded: string[];

/** Sert les fichiers réservés en notant leur chargement ; ceux de `failing` ne se chargent pas. */
function serveFiles(failing: string[] = []) {
  vi.resetModules();
  for (const [path, module] of Object.entries(modules)) {
    vi.doMock(path, () => {
      loaded.push(path);
      if (failing.includes(path)) throw new Error("Failed to load chunk");
      return module;
    });
  }
}

async function renderPage() {
  const { TribunalJudicialActivityExplorer } = await import("./TribunalJudicialActivityExplorer");
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  render(
    <QueryClientProvider client={client}>
      <TribunalJudicialActivityExplorer adjudicationStatisticsEnabled />
    </QueryClientProvider>,
  );
}

describe("/tribunaux : fichiers de l'offre Analyse", () => {
  beforeEach(() => {
    loaded = [];
    mocks.useAuth.mockReturnValue({ session: { user: { id: "user-1" } }, loading: false });
    mocks.fetchPlan.mockResolvedValue({ plan: { hasAnalysisAccess: true } });
  });
  afterEach(cleanup);

  it("ne les charge ni pour un visiteur ni pour un compte sans l'offre", async () => {
    serveFiles();
    mocks.useAuth.mockReturnValue({ session: null, loading: false });
    await renderPage();
    expect(await screen.findByText(/résultats chiffrés sont réservés/i)).toBeTruthy();
    cleanup();

    mocks.useAuth.mockReturnValue({ session: { user: { id: "user-1" } }, loading: false });
    mocks.fetchPlan.mockResolvedValue({ plan: { hasAnalysisAccess: false } });
    await renderPage();
    expect(await screen.findByText(/résultats chiffrés sont réservés/i)).toBeTruthy();

    expect(loaded).toEqual([]);
  });

  it("les charge pour un compte Analyse et affiche les données", async () => {
    serveFiles();
    await renderPage();

    expect(await screen.findByText("Baromètre affiché")).toBeTruthy();
    expect(await screen.findByText("Comparer les ressorts judiciaires")).toBeTruthy();
    expect([...loaded].sort()).toEqual([PRICES, BAROMETER, DIRECTORY].sort());
  });

  it.each([PRICES, BAROMETER])(
    "propose de réessayer quand %s ne se charge pas, puis affiche le baromètre",
    async (failing) => {
      serveFiles([failing]);
      await renderPage();

      const message = await screen.findByText(
        /résultats d’adjudication sont momentanément indisponibles/,
      );
      // Le reste de la page n'est pas touché.
      expect(await screen.findByText("Comparer les ressorts judiciaires")).toBeTruthy();

      vi.doMock(failing, () => modules[failing]);
      fireEvent.click(message.closest("[role=alert]")!.querySelector("button")!);
      expect(await screen.findByText("Baromètre affiché")).toBeTruthy();
    },
  );

  it("propose de réessayer quand l'annuaire ne se charge pas, puis l'affiche", async () => {
    serveFiles([DIRECTORY]);
    await renderPage();
    const message = await screen.findByText("Statistiques temporairement indisponibles");

    vi.doMock(DIRECTORY, () => modules[DIRECTORY]);
    fireEvent.click(message.closest("[role=alert]")!.querySelector("button")!);

    expect(await screen.findByText("Comparer les ressorts judiciaires")).toBeTruthy();
    await waitFor(() =>
      expect(screen.queryByText("Statistiques temporairement indisponibles")).toBeNull(),
    );
  });
});

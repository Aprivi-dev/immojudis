// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SaleAnalysisSet, SaleAnalysisSetListResponse } from "@/lib/sale-analysis-sets";
import { ComparisonsPage } from "./ComparisonsPage";

const mocks = vi.hoisted(() => ({
  userId: "user-1",
  fetch: vi.fn(),
  enableShare: vi.fn(),
  disableShare: vi.fn(),
  deleteSet: vi.fn(),
}));

vi.mock("@/hooks/use-auth", () => ({
  useAuth: () => ({ user: { id: mocks.userId }, loading: false }),
}));

vi.mock("@/lib/client-api", () => ({
  fetchSaleAnalysisSets: mocks.fetch,
  enableSaleComparisonShare: mocks.enableShare,
  disableSaleComparisonShare: mocks.disableShare,
  deleteSaleAnalysisSet: mocks.deleteSet,
}));

afterEach(cleanup);

beforeEach(() => {
  vi.clearAllMocks();
  mocks.fetch.mockResolvedValue({ sets: [], limit: 1, itemLimit: 3 });
  mocks.enableShare.mockResolvedValue({
    enabled: true,
    url: "https://www.immojudis.fr/comparaisons/shared-token",
    expiresAt: "2026-11-01T12:00:00.000Z",
  });
  mocks.disableShare.mockResolvedValue({ enabled: false, url: null, expiresAt: null });
  mocks.deleteSet.mockResolvedValue({ ok: true });
});

function renderPage(response: SaleAnalysisSetListResponse = { sets: [], limit: 1, itemLimit: 3 }) {
  mocks.fetch.mockResolvedValue(response);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <ComparisonsPage />
    </QueryClientProvider>,
  );
}

function comparisonSet(overrides: Partial<SaleAnalysisSet> = {}): SaleAnalysisSet {
  return {
    id: "7d335032-e935-4550-9347-ed22b0f63449",
    user_id: "user-1",
    name: "Maisons à Bordeaux",
    analysis_kind: "comparison",
    notes: null,
    assumptions: {},
    summary_snapshot: {},
    is_archived: false,
    created_at: "2026-09-01T10:00:00.000Z",
    updated_at: "2026-09-02T10:00:00.000Z",
    items: [
      {
        id: "item-1",
        analysis_set_id: "7d335032-e935-4550-9347-ed22b0f63449",
        user_id: "user-1",
        sale_id: "0d335032-e935-4550-9347-ed22b0f63440",
        item_order: 0,
        decision_status: "shortlisted",
        user_max_bid_eur: 120_000,
        target_yield_pct: null,
        expected_margin_pct: null,
        notes: null,
        created_at: "2026-09-01T10:00:00.000Z",
        updated_at: "2026-09-02T10:00:00.000Z",
        sale: {
          id: "0d335032-e935-4550-9347-ed22b0f63440",
          title: "Maison judiciaire",
          city: "Bordeaux",
          department: "33",
          startingPriceEur: 100_000,
          saleDate: "2026-10-15T09:00:00.000Z",
          withdrawn: false,
          status: null,
          investmentScore: 82,
        },
      },
    ],
    summary: {
      itemCount: 1,
      totalStartingPriceEur: 100_000,
      pricedItemCount: 1,
      totalUserMaxBidEur: 120_000,
      userMaxBidCount: 1,
      averageInvestmentScore: 82,
      scoredItemCount: 1,
      earliestDue: { date: "2026-10-15T09:00:00.000Z", closing: false },
      cities: ["Bordeaux"],
    },
    sharing: { enabled: false, sharedAt: null, expiresAt: null },
    ...overrides,
  } as SaleAnalysisSet;
}

describe("ComparisonsPage", () => {
  it("shows a loading state while the saved comparisons are fetched", () => {
    mocks.fetch.mockReturnValue(new Promise(() => {}));
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });

    render(
      <QueryClientProvider client={client}>
        <ComparisonsPage />
      </QueryClientProvider>,
    );

    expect(screen.getByRole("status").textContent).toContain("Chargement de vos comparaisons");
  });

  it("lists a saved comparison, opens its sale detail and creates a share link", async () => {
    renderPage({ sets: [comparisonSet()], limit: 1, itemLimit: 3 });

    expect(await screen.findByRole("heading", { name: "Maisons à Bordeaux" })).toBeTruthy();
    expect(screen.getByRole("link", { name: /Maison judiciaire/ }).getAttribute("href")).toBe(
      "/sales/0d335032-e935-4550-9347-ed22b0f63440",
    );
    // L'origine (« Retour à mes comparaisons ») s'ajoute dès que le lien est approché.
    fireEvent.pointerEnter(screen.getByRole("link", { name: /Maison judiciaire/ }));
    expect(screen.getByRole("link", { name: /Maison judiciaire/ }).getAttribute("href")).toBe(
      "/sales/0d335032-e935-4550-9347-ed22b0f63440?from=%2Fcomparaisons",
    );
    expect(screen.getByText(/Plafonds saisis/)).toBeTruthy();
    expect(screen.getByText(/^Mise à jour le .* · 1 bien$/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Créer un lien de partage" }));

    await waitFor(() =>
      expect(mocks.enableShare).toHaveBeenCalledWith({
        setId: "7d335032-e935-4550-9347-ed22b0f63449",
      }),
    );
    expect(
      (await screen.findByRole("link", { name: "Ouvrir le partage" })).getAttribute("href"),
    ).toBe("https://www.immojudis.fr/comparaisons/shared-token");
  });

  it("shows a starting price of 0 as not communicated, never as 0 €", async () => {
    const base = comparisonSet();
    renderPage({
      sets: [
        comparisonSet({
          items: base.items.map((item) => ({
            ...item,
            sale: item.sale ? { ...item.sale, startingPriceEur: 0 } : item.sale,
          })),
          summary: { ...base.summary, totalStartingPriceEur: null, pricedItemCount: 0 },
        }),
      ],
      limit: 1,
      itemLimit: 3,
    });

    expect(await screen.findByText(/Mise à prix : Prix non communiqué/)).toBeTruthy();
    expect(screen.queryByText(/Mise à prix : 0/)).toBeNull();
    expect(screen.queryByText(/Total partiel/)).toBeNull();
  });

  it("flags a starting-price total that covers only some of the properties", async () => {
    const base = comparisonSet();
    renderPage({
      sets: [
        comparisonSet({
          summary: { ...base.summary, itemCount: 3, pricedItemCount: 2 },
        }),
      ],
      limit: 1,
      itemLimit: 3,
    });

    expect(await screen.findByText("Total partiel : 2 biens sur 3")).toBeTruthy();
    expect(screen.getByText(/^Mise à jour le .* · 3 biens$/)).toBeTruthy();
  });

  it.each([
    ["une annonce retirée", 2, 1, "Sans l’annonce retirée du catalogue"],
    ["deux annonces retirées", 1, 2, "Sans les 2 annonces retirées du catalogue"],
    ["une annonce retirée et une mise à prix absente", 1, 1, "Total partiel : 1 bien sur 3"],
  ])("dit pourquoi le total est partiel : %s", async (_, pricedItemCount, withdrawn, note) => {
    const base = comparisonSet();
    const [item] = base.items;
    renderPage({
      sets: [
        comparisonSet({
          items: [0, 1, 2].map((index) => ({
            ...item,
            id: `item-${index}`,
            sale: { ...item.sale!, withdrawn: index < withdrawn },
          })),
          summary: { ...base.summary, itemCount: 3, pricedItemCount },
        }),
      ],
      limit: 1,
      itemLimit: 3,
    });

    expect((await screen.findByText("Mises à prix")).parentElement?.textContent).toContain(note);
  });

  it("says how many properties the ceilings and the score cover, and hides them without a figure", async () => {
    const base = comparisonSet().summary;
    const metric = (label: string) => screen.getByText(label).parentElement?.textContent;
    const covered = { ...base, itemCount: 3, userMaxBidCount: 1, scoredItemCount: 2 };
    renderPage({ sets: [comparisonSet({ summary: covered })], limit: 1, itemLimit: 3 });
    await screen.findByText("Plafonds saisis");
    expect(metric("Plafonds saisis")).toMatch(/Sur 1 bien$/);
    expect(metric("Score moyen")).toMatch(/Sur 2 biens$/);

    cleanup();
    const empty = {
      ...covered,
      totalUserMaxBidEur: null,
      userMaxBidCount: 0,
      averageInvestmentScore: null,
      scoredItemCount: 0,
    };
    renderPage({ sets: [comparisonSet({ summary: empty })], limit: 1, itemLimit: 3 });
    await screen.findByText("Mises à prix");
    expect(screen.queryByText("Plafonds saisis")).toBeNull();
    expect(screen.queryByText("Score moyen")).toBeNull();
  });

  it("shows the current status of a sale instead of its past date, and never the stored decision", async () => {
    const [item] = comparisonSet().items;
    const watching = { ...item, decision_status: "watching" as const };
    const line = () => screen.getByRole("link", { name: /Maison judiciaire/ }).nextSibling;
    renderPage({ sets: [comparisonSet({ items: [watching] })], limit: 1, itemLimit: 3 });
    await screen.findByText("Mises à prix");
    expect(line()?.textContent).toBe("Audience : 15 octobre 2026");

    cleanup();
    const sale = { ...item.sale!, status: "Vente reportée au 12 mars 2027" };
    renderPage({
      sets: [comparisonSet({ items: [{ ...watching, sale }] })],
      limit: 1,
      itemLimit: 3,
    });
    await screen.findByText("Mises à prix");
    expect(line()?.textContent).toBe("Vente reportée au 12 mars 2027");
  });

  it("gives no link to a withdrawn sale, and no date or price for a sale it cannot read", async () => {
    const [item] = comparisonSet().items;
    const withdrawn = { ...item.sale!, withdrawn: true, status: "Annonce retirée du catalogue" };
    const summary = { ...comparisonSet().summary, earliestDue: null };
    const items = [
      { ...item, sale: withdrawn },
      { ...item, id: "item-2", user_max_bid_eur: null, sale: null },
    ];
    renderPage({ sets: [comparisonSet({ items, summary })], limit: 1, itemLimit: 3 });

    const [gone, unreadable] = (await screen.findAllByRole("listitem")).slice(-2);
    expect(gone.textContent).toContain("Maison judiciaire");
    expect(gone.textContent).toContain("Annonce retirée du catalogue");
    expect(gone.querySelector("a")).toBeNull();
    expect(unreadable.textContent).toBe("Annonce indisponible");
    expect(screen.queryByText("Première échéance")).toBeNull();
  });

  it("writes the first deadline on the day where the sale takes place", async () => {
    // 20 h le 14 janvier en Martinique, minuit UTC le 15.
    const earliestDue = {
      date: "2027-01-14T20:00:00-04:00",
      closing: true,
      timeZone: "America/Martinique",
    };
    const summary = { ...comparisonSet().summary, earliestDue };
    renderPage({ sets: [comparisonSet({ summary })], limit: 1, itemLimit: 3 });

    expect((await screen.findByText("Première échéance")).parentElement?.textContent).toContain(
      "14 janvier 2027",
    );
  });

  it("shows no partial note when every property has a starting price", async () => {
    renderPage({ sets: [comparisonSet()], limit: 1, itemLimit: 3 });

    await screen.findByText("Mises à prix");
    expect(screen.queryByText(/Total partiel/)).toBeNull();
  });

  it("explains how to start when there are no saved comparisons", async () => {
    renderPage();

    expect(
      await screen.findByRole("heading", { name: "Aucune comparaison enregistrée" }),
    ).toBeTruthy();
    expect(screen.getByRole("link", { name: "Ouvrir le catalogue" }).getAttribute("href")).toBe(
      "/sales",
    );
    expect(
      screen.getByText(/partagez une comparaison avec un proche, votre avocat ou votre notaire\./),
    ).toBeTruthy();
  });

  it("keeps the error state visible and retries the API request", async () => {
    mocks.fetch.mockRejectedValueOnce(new Error("Service momentanément indisponible"));
    mocks.fetch.mockResolvedValueOnce({ sets: [comparisonSet()], limit: 1, itemLimit: 3 });
    const view = renderPage();

    expect((await screen.findByRole("alert")).textContent).toContain(
      "Service momentanément indisponible",
    );
    fireEvent.click(screen.getByRole("button", { name: "Réessayer" }));
    expect(await screen.findByRole("heading", { name: "Maisons à Bordeaux" })).toBeTruthy();
    expect(mocks.fetch).toHaveBeenCalledTimes(2);
    view.unmount();
  });

  it("suit la mise en page des pages de compte et les couleurs de la charte (repasse design n° 12, 14, 15, 17)", async () => {
    const { container } = renderPage({
      sets: [
        comparisonSet({
          sharing: {
            enabled: true,
            sharedAt: "2026-10-01T10:00:00.000Z",
            expiresAt: "2026-11-30T10:00:00.000Z",
          },
        }),
      ],
      limit: 1,
      itemLimit: 3,
    });

    await screen.findByRole("heading", { name: "Maisons à Bordeaux" });
    const title = screen.getByRole("heading", { level: 1, name: "Mes comparaisons" });
    expect(title.previousElementSibling?.textContent).toBe("Mon espace");
    expect(screen.getByText(/Lien actif jusqu’au/).className).toContain("bg-success-tint");
    const remove = screen.getByRole("button", { name: "Supprimer" });
    expect(remove.className).toContain("text-danger");
    for (const name of ["Générer un nouveau lien", "Désactiver le lien", "Supprimer"]) {
      expect(screen.getByRole("button", { name }).className).toContain("min-h-11");
    }
    expect(container.innerHTML).not.toMatch(/\b(?:text|bg|border)-(?:red|amber|emerald)-\d/);
    expect(container.innerHTML).not.toMatch(/liquid-|glass-|text-\[11px\]/);
  });
});

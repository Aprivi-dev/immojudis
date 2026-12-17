// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AuctionSale } from "@/lib/types";
import { searchTrailKey } from "@/lib/search/search-trail";
import type { SalesSearchParams } from "@/lib/search/search-url-state";

vi.setConfig({ testTimeout: 15_000 });

/**
 * « Mes points à écarter » dans /sales : la ligne des cartes, l'interrupteur et son compteur, et rien
 * du filtre hors du navigateur (adresse, alerte, export, fil de la fiche, mesure d'audience).
 */
const state = vi.hoisted(() => ({
  plan: "analyse" as "analyse" | "decouverte",
  profile: vi.fn(),
  fetchAccessPlan: vi.fn(),
  fetchSearchResults: vi.fn(),
  fetchSearchCount: vi.fn(),
  fetchSearchHiddenCount: vi.fn(),
  exportSalesCsv: vi.fn(),
  createAlertFromSearch: vi.fn(),
  trackProductEvent: vi.fn(),
  track: vi.fn(),
}));

vi.mock("@/hooks/use-auth", () => ({
  useAuth: () => ({ user: { id: "user-1" }, loading: false, session: null, authError: null }),
}));
vi.mock("@/hooks/use-investor-profile", () => ({ useInvestorProfile: state.profile }));
vi.mock("@/hooks/use-create-alert", () => ({
  useCreateAlert: () => ({
    createAlertFromSearch: state.createAlertFromSearch,
    explainReservedFeature: vi.fn(),
    saving: false,
  }),
}));
vi.mock("@/lib/product-events", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/product-events")>()),
  trackProductEvent: state.trackProductEvent,
}));
vi.mock("@vercel/analytics", () => ({ track: state.track }));
vi.mock("./MapPanel", () => ({ MapPanel: () => <div data-testid="map-panel" /> }));
// Le bouton d'alerte réduit à son clic : la fenêtre de fréquence n'est pas l'objet de ces tests.
vi.mock("./SearchHeader", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./SearchHeader")>()),
  SaveSearchButton: ({ label, onClick }: { label?: string; onClick: () => void }) => (
    <button type="button" onClick={() => onClick()}>
      {label ?? "Créer une alerte"}
    </button>
  ),
}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/sales",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), back: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/lib/client-api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/client-api")>()),
  fetchSalesAiReviewProjections: vi.fn(async () => ({ projections: [] })),
  fetchNotificationPreferences: vi.fn(async () => ({ preferences: { alertEmailEnabled: false } })),
  exportSalesCsv: state.exportSalesCsv,
}));
vi.mock("@/lib/download-blob", () => ({ downloadBlob: vi.fn() }));
vi.mock("@/lib/client-billing", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/client-billing")>()),
  fetchAccessPlan: state.fetchAccessPlan,
}));
vi.mock("@/lib/search/search-service", () => ({
  fetchSearchResults: state.fetchSearchResults,
  fetchSearchCount: state.fetchSearchCount,
  fetchSearchHiddenCount: state.fetchSearchHiddenCount,
  fetchSearchMapResults: vi.fn(async () => []),
  fetchSearchPhotoMirrors: vi.fn(async () => new Map()),
}));

import { SearchPage } from "./SearchPage";

const FILTER_KEY = "immojudis.excluded-points-filter";
const TRAIL_KEY = "immojudis.search-trail";
const SWITCH = { name: "Masquer les ventes contraires à mes points à écarter" };
const EXPORT_NOTE =
  "L’export et les « Repères » portent sur toute la recherche : ils ne tiennent pas compte de vos points à écarter.";

const sale = (id: string, occupancy_status: string) =>
  ({
    id,
    starting_price_eur: 80_000,
    sale_venue_type: "tribunal",
    sale_verification_status: "verified",
    sale_legal_framework: "judicial_seizure",
    city: "Bordeaux",
    department: "33",
    property_type: "apartment",
    sale_date: "2099-10-20T09:00:00Z",
    app_surface_m2: 50,
    occupancy_status,
    risks: [],
    media: [],
  }) as unknown as AuctionSale;
const FREE = sale("00000000-0000-4000-8000-000000000001", "vacant");
const OCCUPIED = sale("00000000-0000-4000-8000-000000000002", "occupied");

const profileWith = (excludedPoints: string[] | null, loading = false) => ({
  profile: excludedPoints
    ? {
        downPaymentEur: null,
        targetMarginPct: null,
        worksPerM2Eur: null,
        strategy: null,
        excludedPoints,
      }
    : null,
  loading,
  failed: false,
  retry: vi.fn(),
  retrying: false,
});

function page(search: SalesSearchParams, client: QueryClient) {
  return (
    <QueryClientProvider client={client}>
      <SearchPage search={search} serverSeeded={false} />
    </QueryClientProvider>
  );
}

function renderPage(search: SalesSearchParams = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return { client, ...render(page(search, client)) };
}

/** Le filtre de lignes reçu par la recherche : il masque ici les biens occupés. */
beforeEach(() => {
  state.plan = "analyse";
  state.profile.mockReset().mockReturnValue(profileWith(["occupied"]));
  state.fetchAccessPlan.mockReset().mockImplementation(async () => ({
    plan: {
      plan: state.plan,
      hasAnalysisAccess: state.plan === "analyse",
      features: {
        salesStatistics: "included",
        dpeExplorer: "included",
        salesCsvExport: state.plan === "analyse" ? "included" : "locked",
        watchedZones: "included",
        smartAlerts: "included",
      },
    },
  }));
  state.fetchSearchResults
    .mockReset()
    .mockImplementation(async ({ rowFilter }) =>
      rowFilter ? rowFilter.keep([FREE, OCCUPIED]) : [FREE, OCCUPIED],
    );
  state.fetchSearchCount
    .mockReset()
    .mockImplementation(async ({ rowFilter }) => (rowFilter ? 1 : 2));
  state.fetchSearchHiddenCount.mockReset().mockResolvedValue(1);
  state.exportSalesCsv.mockReset().mockResolvedValue({ blob: new Blob(), filename: "ventes.csv" });
  state.createAlertFromSearch.mockReset().mockResolvedValue({ status: "created" });
  state.trackProductEvent.mockReset();
  state.track.mockReset();
  window.sessionStorage.clear();
  window.localStorage.clear();
  window.history.replaceState(null, "", "/sales");
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
    dispatchEvent: () => false,
  })) as typeof window.matchMedia;
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("/sales, compte Analyse avec des points à écarter", () => {
  it("ligne « Contraire à vos choix » sur la seule carte concernée ; interrupteur désactivé, rien d'écrit", async () => {
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    renderPage();
    const toggle = (await screen.findByRole("switch", SWITCH)) as HTMLInputElement;
    expect(toggle.checked).toBe(false);
    await waitFor(() => expect(screen.getAllByTestId("card-excluded-note")).toHaveLength(1));
    expect(screen.getByTestId("card-excluded-note").textContent).toBe(
      "Contraire à vos choix : Bien occupé",
    );
    // Désactivé : ni compteur, ni mention de l'export, ni filtre passé à la recherche.
    expect(screen.queryByText(EXPORT_NOTE)).toBeNull();
    expect(state.fetchSearchHiddenCount).not.toHaveBeenCalled();
    expect(state.fetchSearchResults.mock.calls.every(([options]) => !options.rowFilter)).toBe(true);
    // Rien n'est écrit par défaut : l'état ne se garde qu'au clic.
    expect(setItem.mock.calls.filter(([key]) => key === FILTER_KEY)).toEqual([]);
  });

  it("activé : liste filtrée, compteur, mention de l'export ; état gardé dans l'onglet, sans mesure d'audience", async () => {
    const localSet = vi.spyOn(window.localStorage, "setItem");
    renderPage();
    fireEvent.click(await screen.findByRole("switch", SWITCH));

    expect(JSON.parse(window.sessionStorage.getItem(FILTER_KEY) ?? "null")).toEqual({
      version: 1,
      hide: true,
      hideUnknownOccupancy: false,
    });
    await waitFor(() => expect(screen.getAllByRole("article")).toHaveLength(1));
    expect(
      screen.getByText("1 vente masquée selon vos points à écarter").getAttribute("role"),
    ).toBe("status");
    expect(screen.getAllByText(EXPORT_NOTE)).toHaveLength(2);
    expect(state.fetchSearchHiddenCount).toHaveBeenCalledWith(
      expect.objectContaining({
        rowFilter: expect.objectContaining({ keep: expect.any(Function) }),
      }),
    );
    expect(localSet).not.toHaveBeenCalled();
    expect(state.trackProductEvent).not.toHaveBeenCalled();
    expect(state.track).not.toHaveBeenCalled();
  });

  it("filtre actif : ni l'adresse, ni l'alerte, ni l'export, ni le fil de la fiche n'en portent la marque", async () => {
    const search: SalesSearchParams = { city: "Bordeaux" };
    const pushState = vi.spyOn(window.history, "pushState");
    const replaceState = vi.spyOn(window.history, "replaceState");
    renderPage(search);
    fireEvent.click(await screen.findByRole("switch", SWITCH));
    await waitFor(() => expect(screen.getAllByRole("article")).toHaveLength(1));

    // Adresse : aucune écriture due à l'interrupteur (la page 1 ne bouge pas).
    expect(pushState).not.toHaveBeenCalled();
    expect(replaceState).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Créer une alerte sur cette recherche" }));
    await waitFor(() => expect(state.createAlertFromSearch).toHaveBeenCalledOnce());
    expect(state.createAlertFromSearch.mock.calls[0][0]).toStrictEqual(search);

    fireEvent.click(screen.getByRole("button", { name: /Exporter en CSV/ }));
    await waitFor(() => expect(state.exportSalesCsv).toHaveBeenCalledOnce());
    expect(state.exportSalesCsv.mock.calls[0][0]).toStrictEqual({ search });

    // Le fil de la fiche garde la page affichée (filtrée), sous la forme et la clé d'une recherche ordinaire.
    await waitFor(() =>
      expect(JSON.parse(window.sessionStorage.getItem(TRAIL_KEY) ?? "{}").saleIds).toEqual([
        FREE.id,
      ]),
    );
    const trail = JSON.parse(window.sessionStorage.getItem(TRAIL_KEY)!);
    expect(Object.keys(trail).sort()).toEqual(
      ["offset", "saleIds", "savedAt", "search", "total", "version"].sort(),
    );
    // L'adresse de la page (simulée : `/sales`), celle des liens des cartes.
    expect(trail.search).toBe(searchTrailKey("/sales"));
    expect(state.trackProductEvent).not.toHaveBeenCalled();
  });

  it("filtre retenu dans l'onglet : la recherche attend le profil, puis part déjà filtrée", async () => {
    window.sessionStorage.setItem(
      FILTER_KEY,
      JSON.stringify({ version: 1, hide: true, hideUnknownOccupancy: false }),
    );
    state.profile.mockReturnValue(profileWith(null, true));
    const { client, rerender } = renderPage();
    await waitFor(() => expect(state.fetchAccessPlan).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(state.fetchSearchResults).not.toHaveBeenCalled();

    state.profile.mockReturnValue(profileWith(["occupied"]));
    rerender(page({}, client));
    await waitFor(() => expect(screen.getAllByRole("article")).toHaveLength(1));
    expect(state.fetchSearchResults.mock.calls.every(([options]) => options.rowFilter)).toBe(true);
    expect((screen.getByRole("switch", SWITCH) as HTMLInputElement).checked).toBe(true);
  });
});

describe("/sales, sans l'offre Analyse ou sans point coché : rien", () => {
  it.each<[string, () => void]>([
    ["compte Découverte", () => (state.plan = "decouverte")],
    ["aucun point coché", () => state.profile.mockReturnValue(profileWith([]))],
    ["aucun profil", () => state.profile.mockReturnValue(profileWith(null))],
  ])(
    "%s : ni interrupteur, ni ligne sur les cartes, même avec un état gardé",
    async (_case, arrange) => {
      arrange();
      window.sessionStorage.setItem(
        FILTER_KEY,
        JSON.stringify({ version: 1, hide: true, hideUnknownOccupancy: true }),
      );
      renderPage();
      await waitFor(() => expect(screen.getAllByRole("article")).toHaveLength(2));
      expect(screen.queryByRole("switch", SWITCH)).toBeNull();
      expect(screen.queryByTestId("card-excluded-note")).toBeNull();
      expect(state.fetchSearchResults.mock.calls.every(([options]) => !options.rowFilter)).toBe(
        true,
      );
      expect(state.fetchSearchHiddenCount).not.toHaveBeenCalled();
    },
  );
});

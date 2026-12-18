// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AuctionSale } from "@/lib/types";
import { ANONYMOUS_PREVIEW_SCOPE, salesSearchQueryKey } from "@/lib/search/catalog-placeholder";
import { searchTrailKey } from "@/lib/search/search-trail";
import type { SalesSearchParams } from "@/lib/search/search-url-state";

vi.setConfig({ testTimeout: 15_000 });

/**
 * « Mes points à écarter » dans /sales : la ligne des cartes, l'interrupteur et son compteur, et rien
 * du filtre hors du navigateur (adresse, alerte, export, fil de la fiche, mesure d'audience).
 */
const state = vi.hoisted(() => ({
  /** Paramètres hors recherche de l'adresse (`view`), lus par `useSearchParams`. */
  query: "",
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
  useSearchParams: () => new URLSearchParams(state.query),
}));
vi.mock("@/lib/client-api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/client-api")>()),
  fetchSalesAiReviewProjections: vi.fn(async () => ({ projections: [] })),
  fetchNotificationPreferences: vi.fn(async () => ({ preferences: { alertEmailEnabled: false } })),
  fetchSalesStatistics: vi.fn(async () => Promise.reject(new Error("Repères indisponibles"))),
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

function page(search: SalesSearchParams, client: QueryClient, serverSeeded = false) {
  return (
    <QueryClientProvider client={client}>
      <SearchPage search={search} serverSeeded={serverSeeded} />
    </QueryClientProvider>
  );
}

const keepHidden = () =>
  window.sessionStorage.setItem(
    FILTER_KEY,
    JSON.stringify({ version: 1, hide: true, hideUnknownOccupancy: false }),
  );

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
  state.query = "";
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

  it("liste dense (?view=list) : la même ligne « Contraire à vos choix », le même filtre et le même compteur", async () => {
    state.query = "view=list";
    renderPage();
    const links = () =>
      within(screen.getByRole("list", { name: "Résultats en liste" })).getAllByRole("link", {
        name: /^Voir /,
      });
    await waitFor(() => expect(links()).toHaveLength(2));
    expect(screen.getAllByText("Contraire à vos choix : Bien occupé")).toHaveLength(1);
    expect(screen.queryAllByRole("article")).toHaveLength(0);

    fireEvent.click(await screen.findByRole("switch", SWITCH));
    await waitFor(() => expect(links()).toHaveLength(1));
    expect(links()[0].id).toBe(`sale-card-${FREE.id}`);
    expect(screen.getByText("1 vente masquée selon vos points à écarter")).toBeTruthy();
    expect(state.fetchSearchResults.mock.calls.at(-1)?.[0].rowFilter).toBeTruthy();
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

describe("/sales, filtre retenu dans l'onglet", () => {
  it("rechargement avec la liste publique du serveur : elle ne s'affiche pas non filtrée pendant l'attente du profil", async () => {
    keepHidden();
    state.profile.mockReturnValue(profileWith(null, true));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(salesSearchQueryKey("[]", ANONYMOUS_PREVIEW_SCOPE), [FREE, OCCUPIED]);
    const { rerender } = render(page({}, client, true));
    await waitFor(() => expect(state.fetchAccessPlan).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryAllByRole("article")).toHaveLength(0);

    state.profile.mockReturnValue(profileWith(["occupied"]));
    rerender(page({}, client, true));
    await waitFor(() => expect(screen.getAllByRole("article")).toHaveLength(1));
  });

  it("droits du compte pas encore connus : la liste publique attend aussi, sauf sans filtre retenu", async () => {
    state.fetchAccessPlan.mockReset().mockReturnValue(new Promise(() => undefined));
    const seeded = () => {
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      client.setQueryData(salesSearchQueryKey("[]", ANONYMOUS_PREVIEW_SCOPE), [FREE, OCCUPIED]);
      return render(page({}, client, true));
    };
    seeded();
    expect(screen.getAllByRole("article")).toHaveLength(2);
    cleanup();

    keepHidden();
    seeded();
    await waitFor(() => expect(state.fetchAccessPlan).toHaveBeenCalled());
    expect(screen.queryAllByRole("article")).toHaveLength(0);
  });

  it("profil non chargé : l'échec et « Réessayer » à la place de l'interrupteur, la liste servie sans le filtre", async () => {
    keepHidden();
    const retry = vi.fn();
    state.profile.mockReturnValue({ ...profileWith(null), failed: true, retry });
    renderPage();
    await waitFor(() => expect(screen.getAllByRole("article")).toHaveLength(2));
    expect(screen.getByRole("alert").textContent).toBe(
      "Vos points à écarter n’ont pas pu être chargés.",
    );
    expect(screen.queryByRole("switch", SWITCH)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Réessayer" }));
    expect(retry).toHaveBeenCalledOnce();
    expect(state.fetchSearchResults.mock.calls.every(([options]) => !options.rowFilter)).toBe(true);
  });

  it("liste et profil en échec : deux alertes distinctes, et deux « Réessayer » que leur description distingue", async () => {
    const retryProfile = vi.fn();
    state.profile.mockReturnValue({ ...profileWith(null), failed: true, retry: retryProfile });
    state.fetchSearchResults.mockRejectedValue(new Error("Catalogue indisponible"));
    renderPage();

    await waitFor(() => expect(screen.getAllByRole("alert")).toHaveLength(2));
    // Le message des points, au-dessus de la liste, puis celui de la liste.
    const [points, list] = screen.getAllByRole("alert").map((alert) => alert.textContent);
    expect(list).toMatch(/^Le catalogue ne répond pas pour le moment\./);
    expect(points).toBe("Vos points à écarter n’ont pas pu être chargés.");
    expect(screen.getAllByRole("button", { name: "Réessayer" })).toHaveLength(2);
    const pointsRetry = screen.getByRole("button", {
      name: "Réessayer",
      description: "Vos points à écarter n’ont pas pu être chargés.",
    });
    fireEvent.click(pointsRetry);
    expect(retryProfile).toHaveBeenCalledOnce();
    const listRetry = screen
      .getAllByRole("button", { name: "Réessayer" })
      .find((button) => button !== pointsRetry)!;
    expect(listRetry.hasAttribute("aria-describedby")).toBe(false);
  });

  it("nombre de ventes masquées en échec : la zone annoncée le dit", async () => {
    keepHidden();
    state.fetchSearchHiddenCount.mockRejectedValue(new Error("Base indisponible"));
    renderPage();
    await waitFor(() => expect(screen.getAllByRole("article")).toHaveLength(1));
    expect(
      (
        await screen.findByText("Nombre de ventes masquées indisponible pour le moment.")
      ).getAttribute("role"),
    ).toBe("status");
  });

  it("nombre de ventes masquées en échec : « dont M cette semaine » n'est pas compté sans le filtre", async () => {
    keepHidden();
    state.fetchSearchHiddenCount.mockRejectedValue(new Error("Base indisponible"));
    // La semaine, comptée sans le filtre, aurait un chiffre affichable (1 sur un total filtré de 1).
    state.fetchSearchCount.mockImplementation(async ({ search, rowFilter }) =>
      rowFilter || Object.keys(search).length ? 1 : 2,
    );
    renderPage();
    await screen.findByText("Nombre de ventes masquées indisponible pour le moment.");
    await waitFor(() => expect(screen.getAllByRole("article")).toHaveLength(1));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(
      state.fetchSearchCount.mock.calls.filter(([options]) => Object.keys(options.search).length),
    ).toEqual([]);
    expect(document.body.textContent).not.toMatch(/cette semaine/);
  });

  it.each<[string, number | null, boolean]>([
    ["recherche filtrée", 1, true],
    ["garde-fou atteint, recherche servie sans le filtre", null, false],
  ])("« dont M cette semaine » : %s", async (_case, hidden, weekFiltered) => {
    keepHidden();
    state.fetchSearchHiddenCount.mockResolvedValue(hidden);
    renderPage();
    const weekCalls = () =>
      state.fetchSearchCount.mock.calls.filter(([options]) => Object.keys(options.search).length);
    await waitFor(() => expect(weekCalls().length).toBeGreaterThan(0));
    expect(weekCalls().every(([options]) => Boolean(options.rowFilter) === weekFiltered)).toBe(
      true,
    );
  });

  it("relectures automatiques espacées à 5 minutes quand le filtre est actif (60 s sinon)", async () => {
    const intervals = (client: QueryClient) =>
      client
        .getQueryCache()
        .findAll()
        .filter((query) => /^sales-search(?:-count|-hidden)?$/.test(String(query.queryKey[0])))
        .flatMap((query) => query.observers.map((observer) => observer.options.refetchInterval));
    const plain = renderPage();
    await waitFor(() => expect(screen.getAllByRole("article")).toHaveLength(2));
    expect(new Set(intervals(plain.client))).toEqual(new Set([60_000]));
    cleanup();

    keepHidden();
    const filtered = renderPage();
    await waitFor(() => expect(screen.getAllByRole("article")).toHaveLength(1));
    await waitFor(() => expect(state.fetchSearchHiddenCount).toHaveBeenCalled());
    expect(new Set(intervals(filtered.client))).toEqual(new Set([5 * 60_000]));
  });

  it("repères du serveur absents : pas de repli calculé sur la page filtrée", async () => {
    keepHidden();
    renderPage();
    await waitFor(() => expect(screen.getAllByRole("article")).toHaveLength(1));
    const details = screen.getByText("Repères sur cette recherche").closest("details")!;
    details.open = true;
    fireEvent(details, new Event("toggle"));
    const median = await screen.findByText("Prix médian");
    await waitFor(() => expect(median.closest("div")?.querySelector("dd")?.textContent).toBe("—"));
    expect(median.closest("div")?.querySelector("dd")?.textContent).not.toContain("80");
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

// @vitest-environment jsdom

import { useEffect } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AuctionSale } from "@/lib/types";
import type { SalesSearchParams } from "@/lib/search/search-url-state";

vi.setConfig({ testTimeout: 15_000 });

/**
 * Carte de /sales : sur ordinateur, elle ne démarre (et ses points ne sont lus) que sur un geste fait
 * dans sa zone ; la zone de l'adresse est transmise à la carte, et le cadrage de départ ne réécrit
 * pas l'adresse.
 */
const state = vi.hoisted(() => ({
  desktop: true,
  fetchAccessPlan: vi.fn(),
  fetchSearchResults: vi.fn(),
  fetchSearchCount: vi.fn(),
  fetchSearchMapResults: vi.fn(),
  fetchSalesAiReviewProjections: vi.fn(),
  mapProps: null as null | Record<string, unknown>,
  mapMounts: 0,
  user: { id: "user-1" } as { id: string } | null,
}));

vi.mock("@/hooks/use-auth", () => ({
  useAuth: () => ({
    user: state.user,
    loading: false,
    session: null,
    authError: null,
  }),
}));
vi.mock("./MapPanel", () => ({
  MapPanel: (props: Record<string, unknown>) => {
    state.mapProps = props;
    useEffect(() => {
      state.mapMounts += 1;
    }, []);
    return <div data-testid="map-panel" />;
  },
}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/sales",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), back: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/lib/client-api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/client-api")>()),
  // Profil d'investisseur : aucun (réponse de /api/investor-profile), sans requête réelle.
  fetchInvestorProfile: vi.fn(async () => ({ profile: null })),
  fetchSalesAiReviewProjections: state.fetchSalesAiReviewProjections,
  fetchNotificationPreferences: vi.fn(async () => ({ preferences: { alertEmailEnabled: false } })),
}));
vi.mock("@/lib/client-billing", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/client-billing")>()),
  fetchAccessPlan: state.fetchAccessPlan,
}));
vi.mock("@/lib/search/search-service", () => ({
  fetchSearchResults: state.fetchSearchResults,
  fetchSearchCount: state.fetchSearchCount,
  fetchSearchMapResults: state.fetchSearchMapResults,
  fetchSearchPhotoMirrors: vi.fn(async () => new Map()),
}));

import { SalesPage } from "@/app/sales/sales-page";
import { SearchPage } from "./SearchPage";

const rows = ["a", "b"].map((id) => ({
  id: `sale-${id}`,
  starting_price_eur: 80_000,
  sale_venue_type: "tribunal",
  sale_verification_status: "verified",
  city: `Ville ${id}`,
  department: "33",
  property_type: "apartment",
  sale_date: "2099-10-20T09:00:00Z",
  app_surface_m2: 50,
  latitude: 45.7,
  longitude: 4.8,
  media: [],
})) as unknown as AuctionSale[];

const VIEWPORT = { north: 45.9, south: 45.6, east: 5.1, west: 4.6 };

function renderPage(search: SalesSearchParams) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <SearchPage search={search} serverSeeded={false} />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  state.desktop = true;
  state.mapProps = null;
  state.mapMounts = 0;
  state.user = { id: "user-1" };
  state.fetchAccessPlan.mockReset().mockResolvedValue({
    plan: {
      plan: "analyse",
      hasAnalysisAccess: true,
      features: {
        salesStatistics: "included",
        dpeExplorer: "included",
        salesCsvExport: "included",
        watchedZones: "included",
        smartAlerts: "included",
      },
    },
  });
  state.fetchSearchResults.mockReset().mockResolvedValue(rows);
  state.fetchSearchCount.mockReset().mockResolvedValue(rows.length);
  state.fetchSearchMapResults.mockReset().mockResolvedValue(rows);
  state.fetchSalesAiReviewProjections.mockReset().mockResolvedValue({ projections: [] });
  window.matchMedia = ((query: string) => ({
    matches: state.desktop && query.includes("min-width: 64rem"),
    media: query,
    onchange: null,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
    dispatchEvent: () => false,
  })) as typeof window.matchMedia;
  window.history.replaceState(null, "", "/sales");
  vi.spyOn(window.history, "replaceState");
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

/** Laisse l'effet qui lit les gestes s'abonner, puis les files du navigateur se vider. */
async function flushPaint() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 600));
  });
}

describe("/sales sur ordinateur : la carte ne démarre que sur un geste dans sa zone", () => {
  it("ne démarre pas, et ne lit aucun point, au défilement de la page ni au survol de la zone", async () => {
    renderPage({});
    await waitFor(() => expect(screen.getAllByRole("article")).toHaveLength(rows.length));
    const zone = document.getElementById("sales-map")!;
    expect(zone).toBeTruthy();

    fireEvent.wheel(window);
    fireEvent.wheel(screen.getAllByRole("article")[0]);
    fireEvent.pointerDown(screen.getAllByRole("article")[0]);
    fireEvent.pointerEnter(zone, { pointerType: "mouse" });
    fireEvent.mouseOver(zone);
    await flushPaint();

    expect(screen.queryByTestId("map-panel")).toBeNull();
    expect(screen.getByTestId("map-preview")).toBeTruthy();
    expect(state.fetchSearchMapResults).not.toHaveBeenCalled();
  });

  it("démarre d'emblée quand l'adresse arrive avec ?map=true (demande explicite)", async () => {
    renderPage({ map: true });
    // Le module de la carte se charge à la demande : au premier chargement à froid (CI), il peut
    // dépasser le délai par défaut de 1 s.
    expect(await screen.findByTestId("map-panel", {}, { timeout: 5_000 })).toBeTruthy();
    expect(screen.queryByTestId("map-preview")).toBeNull();
    // Une seule carte : la carte du mobile ne démarre pas avant que l'écran large soit connu.
    expect(state.mapMounts).toBe(1);
    await waitFor(() => expect(state.fetchSearchMapResults).toHaveBeenCalled());
  });

  it("démarre à la molette sur la zone, puis lit les points de la carte", async () => {
    renderPage({});
    await waitFor(() => expect(screen.getAllByRole("article")).toHaveLength(rows.length));

    fireEvent.wheel(document.getElementById("sales-map")!);
    await flushPaint();

    expect(await screen.findByTestId("map-panel")).toBeTruthy();
    await waitFor(() => expect(state.fetchSearchMapResults).toHaveBeenCalled());
  });

  it("démarre au bouton « Afficher la carte »", async () => {
    renderPage({});
    await waitFor(() => expect(screen.getAllByRole("article")).toHaveLength(rows.length));
    fireEvent.click(screen.getByRole("button", { name: "Afficher la carte" }));
    expect(await screen.findByTestId("map-panel")).toBeTruthy();
  });
});

describe("/sales : ce que la carte dit de ses points", () => {
  function renderMap(search: SalesSearchParams) {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const page = (params: SalesSearchParams) => (
      <QueryClientProvider client={client}>
        <SearchPage search={{ ...params, map: true }} serverSeeded={false} />
      </QueryClientProvider>
    );
    const view = render(page(search));
    return { client, search: (params: SalesSearchParams) => view.rerender(page(params)) };
  }
  const settled = () =>
    waitFor(
      () => {
        expect(state.fetchSearchMapResults).toHaveBeenCalled();
        expect(state.mapProps).toMatchObject({ isLoading: false, showsPreviousSearch: false });
      },
      { timeout: 5_000 },
    );
  const pending = () => new Promise(() => undefined);

  it("se tait pendant une relecture de fond, et annonce une nouvelle recherche", async () => {
    const page = renderMap({});
    await settled();

    state.fetchSearchMapResults.mockClear().mockImplementation(pending);
    act(() => void page.client.invalidateQueries());
    await waitFor(() => expect(state.fetchSearchMapResults).toHaveBeenCalled());
    await flushPaint();
    expect(state.mapProps).toMatchObject({ isLoading: false, showsPreviousSearch: false });

    page.search({ maxPrice: 90_000 });
    await waitFor(() => expect(state.mapProps).toMatchObject({ showsPreviousSearch: true }));
  });

  it("visiteur sans compte : annonce aussi les points d'une recherche précédente", async () => {
    state.user = null;
    const page = renderMap({});
    await waitFor(() => expect((state.mapProps?.sales as AuctionSale[])?.length).toBe(2), {
      timeout: 5_000,
    });
    expect(state.mapProps).toMatchObject({ showsPreviousSearch: false });
    state.fetchSearchResults.mockImplementation(pending);
    page.search({ maxPrice: 90_000 });
    await waitFor(() => expect(state.mapProps).toMatchObject({ showsPreviousSearch: true }));
  });

  it("dit « aucune vente » pour une recherche vide, « sans position » pour des ventes lues", async () => {
    state.fetchSearchResults.mockResolvedValue([]);
    state.fetchSearchMapResults.mockResolvedValue([]);
    state.fetchSearchCount.mockResolvedValue(0);
    const page = renderMap({});
    await settled();
    await waitFor(() => expect(state.mapProps).toMatchObject({ emptyReason: "noResults" }));

    const unlocated = { ...rows[0], latitude: null, longitude: null };
    state.fetchSearchResults.mockResolvedValue([unlocated]);
    state.fetchSearchCount.mockResolvedValue(1);
    page.search({ maxPrice: 90_000 });
    await waitFor(() => expect(state.mapProps).toMatchObject({ emptyReason: "unlocated" }));
    expect(state.mapProps).toMatchObject({ sales: [] });
  });

  it.each([0, 2])(
    "se tait tant que le total est celui de la recherche précédente (%i)",
    async (previousTotal) => {
      state.fetchSearchCount.mockResolvedValue(previousTotal);
      const page = renderMap({});
      await settled();

      // Le total de la recherche et celui de la semaine attendent la même réponse.
      let answer!: (total: number) => void;
      const total = new Promise<number>((resolve) => (answer = resolve));
      state.fetchSearchCount.mockImplementation(() => total);
      state.fetchSearchResults.mockResolvedValue([]);
      state.fetchSearchMapResults.mockResolvedValue([]);
      page.search({ maxPrice: 90_000 });
      await waitFor(() => expect(state.mapProps).toMatchObject({ sales: [] }));
      await flushPaint();
      await settled();
      expect(state.mapProps).toMatchObject({ emptyReason: null });

      await act(async () => answer(0));
      await waitFor(() => expect(state.mapProps).toMatchObject({ emptyReason: "noResults" }));
    },
  );

  it("liste et carte en échec : la liste dit l'erreur, la carte ne parle pas d'absence", async () => {
    for (const read of [
      state.fetchSearchResults,
      state.fetchSearchMapResults,
      state.fetchSearchCount,
    ]) {
      read.mockRejectedValue(new Error("Service indisponible"));
    }
    renderMap({});
    expect(await screen.findByRole("alert", {}, { timeout: 5_000 })).toBeTruthy();
    await settled();
    expect(state.mapProps).toMatchObject({ sales: [], emptyReason: null });
  });
});

describe("/sales : cadrage de départ de la carte", () => {
  async function startMap(search: SalesSearchParams) {
    renderPage(search);
    await waitFor(() => expect(screen.getAllByRole("article")).toHaveLength(rows.length));
    fireEvent.click(screen.getByRole("button", { name: "Afficher la carte" }));
    await screen.findByTestId("map-panel");
  }

  it("transmet la zone de l'adresse à la carte", async () => {
    await startMap({ viewport: VIEWPORT, searchAsMove: true });
    expect(state.mapProps?.initialViewport).toEqual(VIEWPORT);
  });

  it("n'a pas de zone à transmettre quand l'adresse n'en porte pas", async () => {
    await startMap({});
    expect(state.mapProps?.initialViewport).toBeNull();
  });

  it("ne réécrit pas l'adresse pour le cadrage de départ, mais suit un déplacement de la personne", async () => {
    await startMap({ viewport: VIEWPORT, searchAsMove: true });
    const onViewportChange = state.mapProps!.onViewportChange as (change: unknown) => void;
    const before = vi.mocked(window.history.replaceState).mock.calls.length;
    const framing = {
      bounds: { north: 51.5, south: 41, east: 9.7, west: -5.6 },
      zoom: 5.7,
      initial: true,
    };
    await act(async () => {
      onViewportChange(framing);
      await new Promise((resolve) => setTimeout(resolve, 700));
    });
    expect(vi.mocked(window.history.replaceState).mock.calls.length).toBe(before);

    const moved = {
      bounds: { north: 44.9, south: 44.7, east: -0.5, west: -0.7 },
      zoom: 11,
      initial: false,
    };
    await act(async () => {
      onViewportChange(moved);
      await new Promise((resolve) => setTimeout(resolve, 700));
    });
    const urls = vi.mocked(window.history.replaceState).mock.calls.map(([, , url]) => String(url));
    expect(urls.at(-1)).toContain("bbox=-0.7%2C44.7%2C-0.5%2C44.9");
  });

  it("un « Retour » juste après un déplacement n'écrit pas sa zone dans l'entrée retrouvée", async () => {
    await startMap({ viewport: VIEWPORT, searchAsMove: true });
    const onViewportChange = state.mapProps!.onViewportChange as (change: unknown) => void;
    const before = vi.mocked(window.history.replaceState).mock.calls.length;
    const moved = { bounds: { north: 44.9, south: 44.7, east: -0.5, west: -0.7 }, zoom: 11 };
    vi.useFakeTimers();
    act(() => {
      onViewportChange({ ...moved, initial: false });
      window.dispatchEvent(new PopStateEvent("popstate"));
      vi.advanceTimersByTime(600);
    });
    expect(vi.mocked(window.history.replaceState).mock.calls.length).toBe(before);
  });

  it("au plafond de 1 000 points, garde les ventes de la page, même d'identifiant le plus grand", async () => {
    // Les points arrivent triés par identifiant : les ventes de la page (« sale-… ») en dernier.
    const others = Array.from({ length: 1_000 }, (_, index) => ({
      ...rows[0],
      id: `pt-${String(index).padStart(4, "0")}`,
    }));
    state.fetchSearchMapResults.mockResolvedValue([...others, ...rows]);
    await startMap({});
    await waitFor(() => expect((state.mapProps?.sales as AuctionSale[]).length).toBe(1_000));
    const drawn = (state.mapProps!.sales as AuctionSale[]).map((sale) => sale.id);
    expect(drawn).toEqual(expect.arrayContaining(["sale-a", "sale-b"]));
    // Page et carte réunies : la relecture IA ne demande pas plus que les 1 000 points dessinés.
    await waitFor(() =>
      expect(state.fetchSalesAiReviewProjections.mock.calls.at(-1)?.[0]).toHaveLength(1_000),
    );
  });

  it("couper « Rechercher en déplaçant la carte » retire la zone de l'adresse", async () => {
    await startMap({ viewport: VIEWPORT, searchAsMove: true });
    const onSearchAsMoveChange = state.mapProps!.onSearchAsMoveChange as (on: boolean) => void;
    act(() => onSearchAsMoveChange(false));
    const params = new URLSearchParams(window.location.search);
    expect(params.has("bbox")).toBe(false);
    expect(params.has("searchAsMove")).toBe(false);
  });

  it("un autre lieu saisi retire la zone de l'adresse et coupe l'option", async () => {
    renderPage({ viewport: VIEWPORT, searchAsMove: true });
    await waitFor(() => expect(screen.getAllByRole("article")).toHaveLength(rows.length));
    fireEvent.change(screen.getByRole("textbox", { name: "Ville, département ou région" }), {
      target: { value: "Lyon" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Rechercher la localisation" }));
    await waitFor(() => expect(window.location.search).toContain("city=Lyon"));
    const params = new URLSearchParams(window.location.search);
    expect(params.has("bbox")).toBe(false);
    expect(params.has("searchAsMove")).toBe(false);
  });
});

describe("/sales : un lieu choisi dans le panneau des filtres quitte la recherche par la carte", () => {
  async function openFilters(search: SalesSearchParams) {
    renderPage({ ...search, viewport: VIEWPORT, searchAsMove: true });
    await waitFor(() => expect(screen.getAllByRole("article")).toHaveLength(rows.length));
    fireEvent.click(screen.getByRole("button", { name: /^Tous les filtres/ }));
    // Le panneau est chargé à la demande : son premier chargement peut dépasser l'attente par défaut d'une seconde.
    await screen.findByRole("button", { name: "Fermer" }, { timeout: 5_000 });
  }

  const urlParams = () => new URLSearchParams(window.location.search);

  it.each([
    ["un tribunal choisi", "Tribunal", "tribunal", "Lyon"],
    ["une adresse « autour de » saisie", "Autour de", "aroundAddress", "1 place Bellecour"],
  ])("%s retire la zone de l'adresse et coupe l'option", async (_, field, param, value) => {
    await openFilters({});
    fireEvent.change(screen.getByRole("textbox", { name: field }), { target: { value } });
    await waitFor(() => expect(urlParams().get(param)).toBe(value));
    expect(urlParams().has("bbox")).toBe(false);
    expect(urlParams().has("searchAsMove")).toBe(false);
  });

  it("vider « autour de » retire l'adresse et son rayon, et quitte la zone", async () => {
    await openFilters({ aroundAddress: "1 place Bellecour", aroundRadius: 15 });
    const replaced = vi.mocked(window.history.replaceState).mock.calls.length;
    fireEvent.change(screen.getByRole("textbox", { name: "Autour de" }), { target: { value: "" } });
    await waitFor(() =>
      expect(vi.mocked(window.history.replaceState).mock.calls.length).toBeGreaterThan(replaced),
    );
    expect(urlParams().has("aroundAddress")).toBe(false);
    expect(urlParams().has("aroundRadius")).toBe(false);
    expect(urlParams().has("bbox")).toBe(false);
    expect(urlParams().has("searchAsMove")).toBe(false);
  });

  it("un rayon saisi sans adresse ne change pas la recherche : la zone et l'option restent", async () => {
    await openFilters({});
    const push = vi.spyOn(window.history, "pushState");
    const replaced = vi.mocked(window.history.replaceState).mock.calls.length;
    fireEvent.change(screen.getByRole("textbox", { name: "Rayon km" }), {
      target: { value: "20" },
    });
    await flushPaint();
    expect(push).not.toHaveBeenCalled();
    expect(vi.mocked(window.history.replaceState).mock.calls.length).toBe(replaced);
  });
});

describe("/sales sans résultat, recherche qui suit la carte : retirer un critère", () => {
  const search = {
    city: "Lyon",
    maxPrice: 150_000,
    viewport: VIEWPORT,
    searchAsMove: true,
  } satisfies SalesSearchParams;

  beforeEach(() => {
    state.fetchSearchResults.mockResolvedValue([]);
    state.fetchSearchCount.mockResolvedValue(0);
  });

  async function removeCriterion(label: string) {
    renderPage(search);
    fireEvent.click(await screen.findByRole("button", { name: `Retirer le critère : ${label}` }));
    return new URLSearchParams(window.location.search);
  }

  it("un lieu retiré quitte la zone de la carte et coupe l'option, comme un autre lieu choisi", async () => {
    const push = vi.spyOn(window.history, "pushState");
    const params = await removeCriterion("Lyon");
    expect(params.has("city")).toBe(false);
    expect(params.has("bbox")).toBe(false);
    expect(params.has("searchAsMove")).toBe(false);
    expect(params.get("maxPrice")).toBe("150000");
    // Une seule étape d'historique, que rien ne réécrit ensuite.
    const replaced = vi.mocked(window.history.replaceState).mock.calls.length;
    await flushPaint();
    expect(push).toHaveBeenCalledTimes(1);
    expect(vi.mocked(window.history.replaceState).mock.calls.length).toBe(replaced);
  });

  it.each([
    [
      "en retirant la puce du lieu",
      () => fireEvent.click(screen.getByRole("button", { name: "Retirer le critère : Lyon" })),
    ],
    [
      "en coupant l'option",
      () => act(() => (state.mapProps!.onSearchAsMoveChange as (on: boolean) => void)(false)),
    ],
  ])(
    "quitter la recherche par la carte %s juste après un déplacement n'y remet pas la zone",
    async (_, leave) => {
      renderPage(search);
      await screen.findByRole("button", { name: "Retirer le critère : Lyon" });
      fireEvent.click(screen.getByRole("button", { name: "Afficher la carte" }));
      await screen.findByTestId("map-panel");
      vi.useFakeTimers();
      const onViewportChange = state.mapProps!.onViewportChange as (change: unknown) => void;
      act(() =>
        onViewportChange({
          bounds: { north: 44.9, south: 44.7, east: -0.5, west: -0.7 },
          zoom: 11,
        }),
      );
      leave();
      act(() => vi.advanceTimersByTime(600));
      const params = new URLSearchParams(window.location.search);
      expect(params.has("bbox")).toBe(false);
      expect(params.has("searchAsMove")).toBe(false);
    },
  );

  it("un critère qui n'est pas un lieu garde la zone et l'option", async () => {
    const params = await removeCriterion("Mise à prix jusqu'à 150 k€");
    expect(params.has("maxPrice")).toBe(false);
    expect(params.get("city")).toBe("Lyon");
    expect(params.get("bbox")).toBe("4.6,45.6,5.1,45.9");
    expect(params.get("searchAsMove")).toBe("true");
  });
});

describe("/sales en aperçu sans compte : les points de la carte ne changent pas à chaque rendu", () => {
  it("un survol (puis sa fin) repasse à la carte le même tableau de ventes", async () => {
    state.user = null;
    renderPage({ map: true });
    await screen.findByTestId("map-panel", {}, { timeout: 5_000 });
    await waitFor(() => expect((state.mapProps?.sales as AuctionSale[]).length).toBe(rows.length));
    expect(state.mapProps?.preview).toBe(true);
    const sales = state.mapProps?.sales;
    const onHover = state.mapProps?.onHover as (saleId: string | null) => void;
    act(() => onHover(rows[0].id));
    act(() => onHover(null));
    // Un nouveau tableau fermerait la liste des ventes d'un même point ouverte sur la carte.
    expect(state.mapProps?.sales).toBe(sales);
  });
});

describe("/sales sur téléphone : une zone choisie sur la carte reste à sa fermeture", () => {
  const moved = { bounds: VIEWPORT, zoom: 11, initial: false };
  const params = () => new URLSearchParams(window.location.search);
  const mapDialog = () => screen.queryByRole("dialog", { name: "Carte des ventes" });
  const settle = () => act(async () => void (await new Promise((done) => setTimeout(done, 50))));

  async function openMap() {
    state.desktop = false;
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <SalesPage />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(screen.getAllByRole("article")).toHaveLength(rows.length));
    fireEvent.click(screen.getByRole("button", { name: "Voir sur la carte" }));
    await screen.findByTestId("map-panel", {}, { timeout: 5_000 });
    act(() => (state.mapProps!.onViewportChange as (change: unknown) => void)(moved));
  }
  const call = (name: string) => act(() => (state.mapProps![name] as () => void)());

  it("« Rechercher dans cette zone » puis « Voir la liste » : la liste garde la zone, « Retour » la défait", async () => {
    await openMap();
    call("onSearchViewport");
    expect(params().has("bbox")).toBe(true);
    call("onShowList");
    await settle();
    expect(mapDialog()).toBeNull();
    expect(params().has("bbox")).toBe(true);
    expect(params().has("map")).toBe(false);

    act(() => window.history.back());
    await settle();
    expect(window.location.search).toBe("");
  });

  it("un déplacement encore en attente s'applique quand « Voir la liste » referme la carte", async () => {
    await openMap();
    act(() => (state.mapProps!.onSearchAsMoveChange as (on: boolean) => void)(true));
    const further = { ...moved, bounds: { north: 44.9, south: 44.7, east: -0.5, west: -0.7 } };
    act(() => (state.mapProps!.onViewportChange as (change: unknown) => void)(further));
    call("onShowList");
    await settle();
    expect(mapDialog()).toBeNull();
    expect(params().get("bbox")).toBe("-0.7,44.7,-0.5,44.9");
  });

  it("une carte refermée n'écrit plus de zone quand sa taille change", async () => {
    await openMap();
    act(() => (state.mapProps!.onSearchAsMoveChange as (on: boolean) => void)(true));
    call("onShowList");
    await settle();
    const kept = window.location.search;
    expect(kept).toContain("searchAsMove=true");

    const resized = { ...moved, bounds: { north: 44.9, south: 44.7, east: -0.5, west: -0.7 } };
    act(() => (state.mapProps!.onViewportChange as (change: unknown) => void)(resized));
    await flushPaint();
    expect(window.location.search).toBe(kept);
  });
});

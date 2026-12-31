// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useSyncExternalStore } from "react";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import type { AuctionSale } from "@/lib/types";
import type { MapPanelProps } from "./MapPanel";

/**
 * Navigation de /sales : historique du navigateur (Retour), liens d'évitement, vérification du
 * compte, rafraîchissements, adresse nettoyée et page hors bornes.
 */
const state = vi.hoisted(() => ({
  listeners: new Set<() => void>(),
  /** Requête que le routeur rend encore quand il n'a pas suivi l'adresse (transition en cours). */
  lateRouterQuery: null as string | null,
  auth: { user: null as null | { id: string }, loading: false },
  fetchSearchResults: vi.fn(),
  fetchSearchCount: vi.fn(),
  fetchSearchMapResults: vi.fn(),
  fetchAccessPlan: vi.fn(),
  router: { push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), back: vi.fn() },
  toast: { message: vi.fn(), error: vi.fn(), success: vi.fn() },
}));

vi.mock("@/hooks/use-auth", () => ({
  useAuth: () => ({ ...state.auth, session: null, authError: null }),
}));
vi.mock("./MapPanel", () => ({
  MapPanel: ({ sales, selectedSaleId, onSelect }: MapPanelProps) => (
    <div data-testid="map-panel" data-selected={selectedSaleId}>
      {sales.map((sale) => (
        <button key={sale.id} type="button" onClick={() => onSelect(sale.id)}>
          Point {sale.city}
        </button>
      ))}
    </div>
  ),
}));
vi.mock("@/lib/toast", () => ({ toast: state.toast }));
vi.mock("@/integrations/supabase/lazy", () => ({
  getSupabase: async () => {
    throw new Error("Aucun appel Supabase attendu dans ce test");
  },
  hasSupabaseAuthHint: () => false,
}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/sales",
  useRouter: () => state.router,
  // Comme Next : `history.pushState` et `replaceState` mettent `useSearchParams` à jour.
  useSearchParams: () => {
    const search = useSyncExternalStore(
      (listener) => {
        state.listeners.add(listener);
        return () => state.listeners.delete(listener);
      },
      () => state.lateRouterQuery ?? window.location.search,
      () => "",
    );
    return new URLSearchParams(search);
  },
}));
vi.mock("@/lib/client-api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/client-api")>()),
  fetchNotificationPreferences: vi.fn(async () => ({ preferences: {} })),
  fetchSalesAiReviewProjections: vi.fn(async () => ({ projections: [] })),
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
import {
  ANONYMOUS_PREVIEW_SCOPE,
  salesSearchCountQueryKey,
  salesSearchQueryKey,
} from "@/lib/search/catalog-placeholder";
import { PLAN_FEATURES } from "@/lib/plans";
import { retryUnlessRefused } from "@/lib/query-retry";
import { SearchRejectedError } from "@/lib/search/search-errors";
import { parseSearchTrail, readSearchTrail, searchTrailStep } from "@/lib/search/search-trail";

/** Identifiant (UUID) de la n-ième vente du catalogue de test. */
const saleId = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
/** La place d'une fiche dans la liste gardée par la recherche, comme la lit le bandeau. */
const trailStep = (id: string, returnTo: string | undefined) =>
  searchTrailStep(parseSearchTrail(readSearchTrail()), id, returnTo);

const sales = Array.from({ length: 24 }, (_, index) => ({
  id: saleId(index + 1),
  starting_price_eur: 50_000 + index * 1000,
  sale_venue_type: "tribunal",
  sale_verification_status: "verified",
  city: `Ville ${index + 1}`,
  department: "93",
  property_type: "apartment",
  sale_date: "2099-10-20T09:00:00Z",
  app_surface_m2: 50,
  media: [],
})) as unknown as AuctionSale[];

function setViewport(desktop: boolean) {
  window.matchMedia = ((query: string) => ({
    matches: desktop,
    media: query,
    onchange: null,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
    dispatchEvent: () => false,
  })) as typeof window.matchMedia;
}

function renderSales(
  url: string,
  { desktop = true, client }: { desktop?: boolean; client?: QueryClient } = {},
) {
  window.history.replaceState(null, "", url);
  setViewport(desktop);
  const queryClient =
    client ?? new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 60_000 } } });
  queryClient.setQueryData(salesSearchQueryKey("[]", ANONYMOUS_PREVIEW_SCOPE), sales);
  queryClient.setQueryData(salesSearchCountQueryKey("[]", ANONYMOUS_PREVIEW_SCOPE), 100);
  return render(
    <QueryClientProvider client={queryClient}>
      <SalesPage serverSeeded />
    </QueryClientProvider>,
  );
}

const pushStateCalls = () =>
  (window.history.pushState as unknown as Mock).mock.calls.map(([, , url]) => String(url));
/** Les adresses remplacées ; un appel sans adresse ne change que l'état de l'entrée. */
const replaceStateCalls = () =>
  (window.history.replaceState as unknown as Mock).mock.calls.flatMap(([, , url]) =>
    url == null ? [] : [String(url)],
  );

beforeEach(() => {
  // jsdom ne fait ni défilement ni mise au point d'un conteneur : la page les demande à un changement de page.
  Element.prototype.scrollIntoView = vi.fn();
  state.auth = { user: null, loading: false };
  state.fetchSearchResults.mockReset().mockResolvedValue(sales);
  state.fetchSearchCount.mockReset().mockResolvedValue(100);
  state.fetchSearchMapResults.mockReset().mockResolvedValue([]);
  state.fetchAccessPlan.mockReset();
  state.router.push.mockReset();
  state.toast.message.mockReset();
  for (const method of ["pushState", "replaceState"] as const) {
    const original = window.history[method].bind(window.history);
    vi.spyOn(window.history, method).mockImplementation((...args) => {
      original(...args);
      act(() => state.listeners.forEach((listener) => listener()));
    });
  }
});

afterEach(() => {
  cleanup();
  state.lateRouterQuery = null;
  vi.useRealTimers();
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/");
});

describe("/sales : « Retour » défait la carte, la page et les filtres validés", () => {
  it("ajoute une entrée d'historique à chaque changement de page (suivante, numéro)", async () => {
    renderSales("/sales");
    fireEvent.click(screen.getByRole("link", { name: "Page suivante" }));
    expect(pushStateCalls()).toEqual(["/sales?page=2"]);

    // La page 2 arrive : la pagination ne bloque plus les clics.
    await waitFor(() => expect(screen.queryByTestId("results-refreshing")).toBeNull());
    fireEvent.click(screen.getByRole("link", { name: "Page 4" }));
    expect(pushStateCalls().at(-1)).toBe("/sales?page=4");
    expect(replaceStateCalls().some((url) => url.includes("page="))).toBe(false);
  });

  it("ajoute une entrée pour un tri choisi et pour un type de vente choisi", async () => {
    renderSales("/sales");
    fireEvent.change(screen.getByRole("combobox", { name: "Tri" }), {
      target: { value: "price_asc" },
    });
    expect(pushStateCalls()).toEqual(["/sales?sort=price_asc"]);

    fireEvent.click(
      within(screen.getByRole("group", { name: "Type de vente" })).getByRole("button", {
        name: "Au tribunal",
      }),
    );
    await waitFor(() => expect(pushStateCalls().at(-1)).toContain("saleType=tribunal"), {
      timeout: 3000,
    });
  });

  it("remplace l'adresse pendant la frappe d'un montant, sans empiler d'entrée", async () => {
    renderSales("/sales");
    fireEvent.change(screen.getByRole("textbox", { name: "Prix maximum" }), {
      target: { value: "150000" },
    });
    await waitFor(() => expect(replaceStateCalls()).toContain("/sales?maxPrice=150000"), {
      timeout: 3000,
    });
    expect(pushStateCalls()).toEqual([]);
  });

  it("rend le critère d'avant la frappe quand la saisie devient illisible", async () => {
    renderSales("/sales?maxPrice=250000");
    const max = screen.getByRole("textbox", { name: "Prix maximum" });
    fireEvent.input(max, { target: { value: "180 000" } });
    await waitFor(() => expect(window.location.search).toBe("?maxPrice=180000"), { timeout: 3000 });

    fireEvent.input(max, { target: { value: "180 000 à 200 000" } });
    await waitFor(() => expect(window.location.search).toBe("?maxPrice=250000"), { timeout: 3000 });
    fireEvent.blur(max);
    expect((max as HTMLInputElement).value).toBe("180 000 à 200 000");
    expect(screen.getByRole("alert").textContent).toMatch(/^Montant illisible/);
  });

  it("ouvre la carte mobile par une entrée d'historique et la ferme par « Retour »", async () => {
    renderSales("/sales", { desktop: false });
    const back = vi.spyOn(window.history, "back").mockImplementation(() => undefined);

    fireEvent.click(screen.getByRole("button", { name: "Voir sur la carte" }));
    expect(pushStateCalls()).toEqual(["/sales?map=true"]);
    // Le bouton « Liste » de la carte plein écran, pas celui de la bascule de vue derrière elle.
    const map = await screen.findByRole("dialog", { name: "Carte des ventes" });

    // Le bouton « Liste » défait l'entrée ajoutée au lieu d'en empiler une.
    fireEvent.click(within(map).getByRole("button", { name: "Liste" }));
    expect(back).toHaveBeenCalledTimes(1);
    expect(replaceStateCalls().some((url) => !url.includes("map=true") && url !== "/sales")).toBe(
      false,
    );
  });

  it("referme une carte ouverte par son adresse sans quitter la page", async () => {
    renderSales("/sales?map=true", { desktop: false });
    const back = vi.spyOn(window.history, "back").mockImplementation(() => undefined);
    const map = await screen.findByRole("dialog", { name: "Carte des ventes" });
    fireEvent.click(within(map).getByRole("button", { name: "Liste" }));
    expect(back).not.toHaveBeenCalled();
    expect(replaceStateCalls().at(-1)).toBe("/sales");
  });

  it("rouvre la liste quand « Retour » enlève ?map=true de l'adresse", async () => {
    renderSales("/sales", { desktop: false });
    fireEvent.click(screen.getByRole("button", { name: "Voir sur la carte" }));
    const map = await screen.findByRole("dialog", { name: "Carte des ventes" });
    expect(within(map).getByRole("button", { name: "Liste" })).toBeTruthy();
    act(() => {
      window.history.replaceState(null, "", "/sales");
    });
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Carte des ventes" })).toBeNull(),
    );
  });
});

describe("/sales sur téléphone : « Retour » referme les filtres et le comparateur", () => {
  /** « Retour » du navigateur : comme Next, l'adresse retrouvée passe dans `useSearchParams`. */
  async function goBack() {
    const landed = new Promise((resolve) =>
      window.addEventListener("popstate", resolve, { once: true }),
    );
    await act(async () => {
      window.history.back();
      await landed;
      state.listeners.forEach((listener) => listener());
    });
  }
  const filtersDialog = () => screen.queryByRole("dialog", { name: "Tous les filtres" });
  async function openFilters() {
    fireEvent.click(
      within(screen.getByRole("group", { name: "Filtres rapides" })).getByRole("button", {
        name: /^Filtres/,
      }),
    );
    // La fenêtre se télécharge à la première ouverture.
    return screen.findByRole("button", { name: "Fermer" }, { timeout: 10_000 });
  }

  it("referme les filtres sans changer d'adresse", async () => {
    renderSales("/sales?city=Pau", { desktop: false });
    await openFilters();
    expect(pushStateCalls()).toHaveLength(1);
    await goBack();
    expect(filtersDialog()).toBeNull();
    expect(window.location.search).toBe("?city=Pau");
  });

  it("garde les critères choisis dans la fenêtre, en une seule étape que « Retour » défait", async () => {
    renderSales("/sales", { desktop: false });
    await openFilters();
    const inWindow = within(filtersDialog()!);
    fireEvent.click(inWindow.getByRole("button", { name: "Au tribunal" }));
    await waitFor(() => expect(window.location.search).toBe("?saleType=tribunal"));
    fireEvent.click(inWindow.getByRole("button", { name: "Maison" }));
    await waitFor(() => expect(window.location.search).toContain("homeTypes=house"));
    expect(pushStateCalls()).toHaveLength(1);

    await goBack();
    expect(filtersDialog()).toBeNull();
    expect(window.location.search).toContain("saleType=tribunal");
    expect(window.location.search).toContain("homeTypes=house");

    await goBack();
    expect(window.location.search).toBe("");
  });

  it.each([
    ["seul", []],
    ["après un critère déjà écrit", ["Au tribunal"]],
  ])("garde le critère choisi juste avant « Retour » (%s)", async (_label, writtenBefore) => {
    renderSales("/sales", { desktop: false });
    await openFilters();
    const inWindow = within(filtersDialog()!);
    for (const name of writtenBefore) {
      fireEvent.click(inWindow.getByRole("button", { name }));
      await waitFor(() => expect(window.location.search).not.toBe(""));
    }
    fireEvent.click(inWindow.getByRole("button", { name: "Maison" }));
    await goBack();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 400));
    });
    expect(filtersDialog()).toBeNull();
    expect(new URLSearchParams(window.location.search).get("homeTypes")).toBe("house");
    expect(window.location.search.includes("saleType=tribunal")).toBe(writtenBefore.length > 0);
    await goBack();
    expect(window.location.search).toBe("");
  });

  it("« Fermer » défait l'entrée ajoutée, sauf si des critères ont changé", async () => {
    renderSales("/sales", { desktop: false });
    const back = vi.spyOn(window.history, "back").mockImplementation(() => undefined);
    fireEvent.click(await openFilters());
    expect(back).toHaveBeenCalledTimes(1);

    const close = await openFilters();
    fireEvent.click(within(filtersDialog()!).getByRole("button", { name: "Au tribunal" }));
    await waitFor(() => expect(window.location.search).toBe("?saleType=tribunal"));
    fireEvent.click(close);
    expect(back).toHaveBeenCalledTimes(1);
    expect(window.location.search).toBe("?saleType=tribunal");
  });

  it("referme le comparateur", async () => {
    renderSales("/sales", { desktop: false });
    fireEvent.click((await screen.findAllByRole("button", { name: /^Comparer Appartement/ }))[0]);
    // La pastille du téléphone : la barre, masquée par le CSS, a un bouton du même nom.
    const pill = () => document.querySelector("[data-comparison-pill]");
    await waitFor(() => expect(pill()).not.toBeNull());
    fireEvent.click(pill()!);
    await screen.findByRole("dialog");
    await goBack();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(window.location.pathname).toBe("/sales");
  });

  it("n'ajoute aucune entrée sur grand écran", async () => {
    renderSales("/sales");
    fireEvent.click(screen.getByRole("button", { name: /^Tous les filtres/ }));
    await screen.findByRole("button", { name: "Fermer" });
    expect(pushStateCalls()).toEqual([]);
  });
});

describe("/sales : ville tapée sans la valider", () => {
  it("s'applique à la sortie du champ, en une seule recherche", async () => {
    renderSales("/sales");
    const place = screen.getByRole("textbox", { name: "Ville, département ou région" });
    fireEvent.change(place, { target: { value: "Bordeaux" } });
    fireEvent.blur(place);
    fireEvent.click(screen.getByRole("button", { name: "Rechercher la localisation" }));
    await waitFor(() => expect(pushStateCalls()).toEqual(["/sales?city=Bordeaux"]));
    await waitFor(() =>
      expect(
        state.fetchSearchResults.mock.calls.filter(([args]) => args.search.city === "Bordeaux"),
      ).toHaveLength(1),
    );
  });

  /** La ville tapée, puis le clic qui fait sortir du champ. */
  function typeCityThenClick(target: HTMLElement) {
    const place = screen.getByRole("textbox", { name: "Ville, département ou région" });
    fireEvent.change(place, { target: { value: "Bordeaux" } });
    fireEvent.blur(place);
    fireEvent.click(target);
  }
  const pause = () => act(async () => void (await new Promise((r) => setTimeout(r, 400))));

  it("la carte ouverte aussitôt garde la ville, et « Liste » la referme", async () => {
    renderSales("/sales", { desktop: false });
    typeCityThenClick(screen.getByRole("button", { name: "Voir sur la carte" }));
    await pause();
    expect(pushStateCalls()).toEqual(["/sales?city=Bordeaux", "/sales?city=Bordeaux&map=true"]);

    const map = await screen.findByRole("dialog", { name: "Carte des ventes" });
    const landed = new Promise((resolve) =>
      window.addEventListener("popstate", resolve, { once: true }),
    );
    await act(async () => {
      fireEvent.click(within(map).getByRole("button", { name: "Liste" }));
      await landed;
      state.listeners.forEach((listener) => listener());
    });
    expect(window.location.search).toBe("?city=Bordeaux");
    expect(screen.queryByRole("dialog", { name: "Carte des ventes" })).toBeNull();
  });

  it("un critère retiré aussitôt garde la ville", async () => {
    state.fetchSearchResults.mockResolvedValue([]);
    state.fetchSearchCount.mockResolvedValue(0);
    renderSales("/sales?homeTypes=house&minPrice=100000");
    typeCityThenClick(
      await screen.findByRole("button", { name: "Retirer le critère : Maison" }, { timeout: 5000 }),
    );
    await pause();
    const query = new URLSearchParams(window.location.search);
    expect(Object.fromEntries(query)).toEqual({ city: "Bordeaux", minPrice: "100000" });
  });

  it.each(["Créer une alerte", "Exporter en CSV (offre Analyse)"])(
    "« %s » part vers la connexion avec la ville, sans rien écrire ensuite",
    async (name) => {
      renderSales("/sales");
      // Le routeur n'a pas encore suivi l'adresse quand le clic agit.
      state.lateRouterQuery = "";
      typeCityThenClick(screen.getByRole("button", { name }));
      expect(state.router.push).toHaveBeenCalledTimes(1);
      const login = new URL(state.router.push.mock.calls[0][0], "https://immojudis.test");
      expect(decodeURIComponent(login.search)).toContain("city=Bordeaux");
      const writes = pushStateCalls().length + replaceStateCalls().length;
      await pause();
      expect(pushStateCalls().length + replaceStateCalls().length).toBe(writes);
    },
  );

  it("compte connecté : la carte de vente cliquée reste en place, et le clic agit", async () => {
    state.auth = { user: { id: "user-a" }, loading: false };
    state.fetchAccessPlan.mockResolvedValue({
      plan: { plan: "analyse", hasAnalysisAccess: true, features: {} },
    });
    renderSales("/sales");
    await waitFor(() => expect(state.fetchSearchResults).toHaveBeenCalled());
    await pause();
    state.fetchSearchResults.mockReturnValue(new Promise(() => undefined));
    // Un prix que la vente cliquée dépasse : le second passage local l'écarte.
    fireEvent.change(screen.getByLabelText("Prix maximum"), { target: { value: "1000" } });
    fireEvent.click(screen.getAllByRole("button", { name: /^Comparer Appartement/ })[0]);
    expect(await screen.findByText(/^1\/\d biens sélectionnés/)).toBeTruthy();
    // Les lignes de la recherche précédente se filtrent ensuite, en attendant les nouvelles.
    await waitFor(() => expect(screen.queryAllByRole("article")).toHaveLength(0));
  });

  it("compte connecté : le point cliqué sur la carte reste en place, et le clic agit", async () => {
    state.auth = { user: { id: "user-a" }, loading: false };
    state.fetchAccessPlan.mockResolvedValue({
      plan: { plan: "analyse", hasAnalysisAccess: true, features: {} },
    });
    state.fetchSearchMapResults.mockResolvedValue(
      sales.map((sale) => ({ ...sale, latitude: 48.9, longitude: 2.4 })),
    );
    renderSales("/sales?map=true");
    const point = await screen.findByRole("button", { name: "Point Ville 1" });
    await pause();
    state.fetchSearchMapResults.mockReturnValue(new Promise(() => undefined));
    // Un prix que la vente cliquée dépasse : le second passage local écarte son point.
    fireEvent.change(screen.getByLabelText("Prix maximum"), { target: { value: "1000" } });
    fireEvent.click(point);
    expect(screen.getByTestId("map-panel").dataset.selected).toBe(saleId(1));
    // Les points de la recherche précédente se filtrent ensuite, en attendant les nouveaux.
    await waitFor(() =>
      expect(screen.queryAllByRole("button", { name: /^Point/ })).toHaveLength(0),
    );
  });

  it("un tri choisi aussitôt au clavier (sans clic) garde la ville", async () => {
    renderSales("/sales");
    const place = screen.getByRole("textbox", { name: "Ville, département ou région" });
    fireEvent.change(place, { target: { value: "Bordeaux" } });
    fireEvent.blur(place);
    fireEvent.change(screen.getByRole("combobox", { name: "Tri" }), {
      target: { value: "price_asc" },
    });
    await pause();
    const query = new URLSearchParams(window.location.search);
    expect(Object.fromEntries(query)).toEqual({ city: "Bordeaux", sort: "price_asc" });
  });

  it("deux critères choisis très vite restent tous les deux", async () => {
    renderSales("/sales");
    const types = within(screen.getByRole("group", { name: "Type de vente" }));
    typeCityThenClick(types.getByRole("button", { name: "Au tribunal" }));
    fireEvent.click(types.getByRole("button", { name: "Chez le notaire" }));
    await pause();
    expect(window.location.search).toBe("?saleType=notary&city=Bordeaux");
    expect(pushStateCalls()).toHaveLength(3);
  });
});

describe("/sales : « Réessayer » après une panne", () => {
  it("relance la liste et le total : la page suivante revient", async () => {
    state.fetchSearchResults.mockRejectedValue(new Error("panne"));
    state.fetchSearchCount.mockRejectedValue(new Error("panne"));
    renderSales("/sales?city=Pau");
    const retry = await screen.findByRole("button", { name: "Réessayer" });
    expect(screen.queryByRole("link", { name: "Page suivante" })).toBeNull();

    state.fetchSearchResults.mockResolvedValue(sales);
    state.fetchSearchCount.mockResolvedValue(100);
    fireEvent.click(retry);
    expect(await screen.findByRole("link", { name: "Page suivante" })).toBeTruthy();
    expect(screen.getByRole("heading", { level: 1 }).textContent).toMatch(/^100 ventes/);
  });
});

describe("/sales : liens d'évitement", () => {
  it("propose résultats, pagination et carte, dans cet ordre, vers des cibles qui existent", () => {
    renderSales("/sales");
    const links = screen
      .getAllByRole("link")
      .filter((link) => link.getAttribute("href")?.startsWith("#"));
    expect(links.map((link) => link.textContent)).toEqual([
      "Aller aux résultats",
      "Aller à la pagination",
      "Aller à la carte",
    ]);
    for (const link of links) {
      const id = link.getAttribute("href")!.slice(1);
      expect(document.getElementById(id), id).not.toBeNull();
    }
  });

  it("ne propose pas la carte du bureau sur mobile", () => {
    renderSales("/sales", { desktop: false });
    expect(screen.queryByRole("link", { name: "Aller à la carte" })).toBeNull();
    expect(screen.getByRole("link", { name: "Aller à la pagination" })).toBeTruthy();
  });
});

describe("/sales : compte en cours de vérification", () => {
  it("n'envoie pas vers la connexion et le dit, pour « Créer une alerte »", () => {
    state.auth = { user: null, loading: true };
    renderSales("/sales");
    fireEvent.click(screen.getByRole("button", { name: "Créer une alerte" }));
    expect(state.toast.message).toHaveBeenCalledWith(
      "Vérification de votre compte en cours. Réessayez dans un instant.",
    );
    expect(state.router.push).not.toHaveBeenCalled();
  });

  it("n'envoie pas vers la connexion et le dit, pour « Exporter en CSV »", () => {
    state.auth = { user: null, loading: true };
    renderSales("/sales");
    fireEvent.click(screen.getByRole("button", { name: "Exporter en CSV (offre Analyse)" }));
    expect(state.toast.message).toHaveBeenCalledWith(
      "Vérification de votre compte en cours. Réessayez dans un instant.",
    );
    expect(state.router.push).not.toHaveBeenCalled();
  });

  it("envoie le visiteur sans compte vers la connexion, une fois la vérification terminée", () => {
    renderSales("/sales");
    fireEvent.click(screen.getByRole("button", { name: "Exporter en CSV (offre Analyse)" }));
    expect(state.toast.message).not.toHaveBeenCalled();
    expect(state.router.push).toHaveBeenCalledWith(expect.stringContaining("/login?"));
  });
});

describe("/sales : rafraîchissements", () => {
  it("ne relit pas la liste en tâche de fond pour un visiteur anonyme", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    renderSales("/sales");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5 * 60_000);
    });
    expect(state.fetchSearchResults).not.toHaveBeenCalled();
    // Le total de la recherche n'est pas relu ; seul le comptage « cette semaine » du titre (non
    // semé par ce test) part une fois, sans relecture ensuite.
    expect(
      state.fetchSearchCount.mock.calls.filter(([args]) => !args.search.minSaleDate),
    ).toHaveLength(0);
    expect(state.fetchSearchCount.mock.calls.length).toBeLessThanOrEqual(1);
  });

  it("relit la liste d'un compte connecté toutes les 60 s", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    state.auth = { user: { id: "user-a" }, loading: false };
    state.fetchAccessPlan.mockResolvedValue({
      plan: { plan: "analyse", hasAnalysisAccess: true, features: {} },
    });
    renderSales("/sales");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    const initial = state.fetchSearchResults.mock.calls.length;
    expect(initial).toBeGreaterThan(0);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(61_000);
    });
    expect(state.fetchSearchResults.mock.calls.length).toBeGreaterThan(initial);
  });

  it("n'ajoute aucun texte à la liste pendant un changement de page : un indicateur dans le compteur", async () => {
    let finish!: (value: AuctionSale[]) => void;
    renderSales("/sales");
    state.fetchSearchResults.mockReturnValue(
      new Promise<AuctionSale[]>((resolve) => {
        finish = resolve;
      }),
    );
    fireEvent.click(screen.getByRole("link", { name: "Page suivante" }));

    await waitFor(() => expect(screen.getByTestId("results-refreshing")).toBeTruthy());
    expect(screen.queryByText("Actualisation des annonces…")).toBeNull();
    // Le compteur annonce toujours la même chose, sans texte de plus.
    const indicator = screen.getByTestId("results-refreshing");
    expect(indicator.textContent).toBe("");
    // Dans la ligne du compteur de la barre de liste.
    expect(indicator.closest("p")!.textContent).toMatch(/ventes/);

    await act(async () => finish(sales));
    await waitFor(() => expect(screen.queryByTestId("results-refreshing")).toBeNull());
  });
});

describe("/sales : adresse nettoyée", () => {
  it("retire d'une adresse ouverte une valeur que la recherche ignore", async () => {
    renderSales("/sales?city=Pau&minPrice=-5&view=table");
    await waitFor(() => expect(window.location.search).toBe("?city=Pau&view=table"));
    expect(new URLSearchParams(window.location.search).has("minPrice")).toBe(false);
  });

  it("ramène un montant démesuré au plafond, sans notation scientifique", async () => {
    renderSales("/sales?maxPrice=1e%2B30");
    await waitFor(() => expect(window.location.search).toBe("?maxPrice=100000000"));
  });

  it("échange les bornes inversées d'une adresse ouverte (mise à prix et surface)", async () => {
    renderSales("/sales?minPrice=500000&maxPrice=100000&minSqft=120&maxSqft=40");
    await waitFor(() =>
      expect(window.location.search).toBe(
        "?minPrice=100000&maxPrice=500000&minSqft=40&maxSqft=120",
      ),
    );
  });

  it("un minimum saisi au-dessus du maximum reste dans son champ, hors de la recherche", async () => {
    renderSales("/sales?maxPrice=100000");
    const min = screen.getByRole<HTMLInputElement>("textbox", { name: "Prix minimum" });
    fireEvent.input(min, { target: { value: "500000" } });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 400));
    });
    expect(window.location.search).toBe("?maxPrice=100000");
    expect(min.value).toBe("500000");
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.blur(min);
    expect(screen.getByRole("alert").textContent).toBe("La mise à prix minimum dépasse le maximum");
  });

  it("ne touche pas à une adresse déjà claire", () => {
    renderSales("/sales?city=Pau&sort=price_asc");
    // Seul l'appel qui pose l'adresse du test : la page ne la réécrit pas.
    expect(replaceStateCalls()).toEqual(["/sales?city=Pau&sort=price_asc"]);
  });
});

describe("/sales : « Page suivante » suit le total, pas la longueur de la page", () => {
  /** La page demandée, une fois lue : `rows` ventes sur `total`. */
  const openPage = async (page: number, rows: number, total: number) => {
    state.fetchSearchResults.mockResolvedValue(sales.slice(0, rows));
    state.fetchSearchCount.mockResolvedValue(total);
    renderSales(`/sales?city=Pau&page=${page}`);
    await waitFor(() => expect(screen.queryByTestId("results-refreshing")).toBeNull());
    await screen.findByText(rows ? / \/ [\d\s]+ ventes$/ : "Aucun résultat sur cette page");
  };
  const next = () => screen.queryByRole("link", { name: "Page suivante" });

  it("reste proposée quand une vente retirée raccourcit la page", async () => {
    await openPage(2, 23, 100);
    fireEvent.click(next()!);
    expect(pushStateCalls()).toEqual(["/sales?city=Pau&page=3"]);
  });

  it.each([
    ["dernière page incomplète", 3, 2, 50],
    ["dernière page pleine", 2, 24, 48],
    ["dernière page pleine, raccourcie d'une vente", 2, 23, 48],
    ["page vide au-delà de la dernière", 4, 0, 50],
    ["dernière page que la recherche sait lire", 417, 24, 20_000],
  ])("n'est pas proposée : %s", async (_case, page, rows, total) => {
    await openPage(page, rows, total);
    expect(next()).toBeNull();
  });

  it("suit aussi le total d'un compte Analyse, avec un filtre avancé", async () => {
    state.auth = { user: { id: "compte" }, loading: false };
    state.fetchAccessPlan.mockResolvedValue({
      plan: { plan: "analyse", hasAnalysisAccess: true, features: PLAN_FEATURES.analyse },
    });
    state.fetchSearchResults.mockResolvedValue(sales.slice(0, 23));
    state.fetchSearchCount.mockResolvedValue(60);
    renderSales("/sales?maxPricePerM2=3000&page=2");
    await waitFor(() => expect(next()).not.toBeNull());
    expect(state.fetchSearchCount).toHaveBeenLastCalledWith(
      expect.objectContaining({ preview: false, discovery: false }),
    );
  });
});

describe("/sales : « Page suivante » pendant la lecture du nouveau total", () => {
  it.each([
    ["n'est pas proposée après une page incomplète", 3, false],
    ["reste proposée après une page pleine", 24, true],
  ])("%s", async (_case, rows, offered) => {
    state.auth = { user: { id: "compte" }, loading: false };
    state.fetchAccessPlan.mockResolvedValue({
      plan: { plan: "analyse", hasAnalysisAccess: true, features: PLAN_FEATURES.analyse },
    });
    state.fetchSearchCount.mockResolvedValue(500);
    renderSales("/sales?city=Pau");
    await waitFor(() => expect(screen.queryByText(/ \/ 500 ventes$/)).not.toBeNull());

    // Autre recherche : ses ventes arrivent, son total pas encore (celui de Pau reste affiché).
    state.fetchSearchResults.mockResolvedValue(
      sales.slice(0, rows).map((sale, index) => ({ ...sale, id: saleId(index + 101) })),
    );
    state.fetchSearchCount.mockReturnValue(new Promise<number>(() => undefined));
    act(() => window.history.pushState(null, "", "/sales?city=Dax"));
    await waitFor(() => expect(document.getElementById(`sale-card-${saleId(101)}`)).not.toBeNull());
    expect(screen.queryByRole("link", { name: "Page suivante" }) !== null).toBe(offered);
  });
});

describe("/sales : page hors bornes", () => {
  it("dit que la page n'existe pas et renvoie à la page 1, sans parler de panne ni rejouer", async () => {
    state.fetchSearchResults.mockRejectedValue(new SearchRejectedError("Page hors limites.", true));
    state.fetchSearchCount.mockRejectedValue(new SearchRejectedError("Page hors limites.", true));
    renderSales("/sales?page=999&city=Pau", {
      client: new QueryClient({ defaultOptions: { queries: { retry: retryUnlessRefused } } }),
    });

    const link = await screen.findByRole("link", { name: "Revenir à la page 1" });
    expect(link.getAttribute("href")).toBe("/sales?city=Pau");
    expect(screen.getByText("Cette page n’existe pas pour cette recherche")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByText(/ne répond pas/)).toBeNull();
    expect(screen.queryByText(/momentanément indisponible/)).toBeNull();
    // Refusée une fois, jamais rejouée.
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    expect(state.fetchSearchResults).toHaveBeenCalledTimes(1);
  });
});

describe("/sales : liste gardée pour « 3 sur 24 dans votre recherche » de la fiche", () => {
  afterEach(() => window.sessionStorage.clear());

  it("garde la page affichée, dans son ordre, avec le total du titre", async () => {
    renderSales("/sales");
    await screen.findAllByRole("link", { name: /Ville 1\b/ });
    await waitFor(() => expect(readSearchTrail()).not.toBeNull());
    expect(trailStep(saleId(3), undefined)).toEqual({
      position: 3,
      total: 100,
      previousHref: `/sales/${saleId(2)}`,
      nextHref: `/sales/${saleId(4)}`,
    });
  });

  it("page 2 : le rang suit les pages précédentes, et la recherche est celle de l'adresse", async () => {
    renderSales("/sales?city=Pau&page=2");
    await waitFor(() =>
      expect(trailStep(saleId(1), "/sales?city=Pau&page=2")).toMatchObject({
        position: 25,
        total: 100,
        previousHref: undefined,
      }),
    );
    // Une fiche venue d'une autre recherche n'y trouve pas sa place.
    expect(trailStep(saleId(1), "/sales?city=Pau")).toBeNull();
  });

  it("pendant un changement de page, garde la page d'avant : jamais ses lignes sous la page suivante", async () => {
    let finish!: (value: AuctionSale[]) => void;
    renderSales("/sales");
    await waitFor(() => expect(trailStep(saleId(3), undefined)?.position).toBe(3));
    state.fetchSearchResults.mockReturnValue(
      new Promise<AuctionSale[]>((resolve) => {
        finish = resolve;
      }),
    );
    fireEvent.click(screen.getByRole("link", { name: "Page suivante" }));
    await waitFor(() => expect(screen.getByTestId("results-refreshing")).toBeTruthy());

    // La page 2 se charge : l'écran montre encore les lignes de la page 1, rien n'est noté.
    expect(trailStep(saleId(1), "/sales?page=2")).toBeNull();
    expect(trailStep(saleId(3), undefined)?.position).toBe(3);

    const secondPage = sales.map((sale, index) => ({ ...sale, id: saleId(index + 25) }));
    await act(async () => finish(secondPage));
    await waitFor(() => expect(trailStep(saleId(25), "/sales?page=2")?.position).toBe(25));
  });
});

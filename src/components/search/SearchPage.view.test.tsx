// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useSyncExternalStore } from "react";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { AuctionSale } from "@/lib/types";

const state = vi.hoisted(() => ({
  listeners: new Set<() => void>(),
  fetchSearchResults: vi.fn(),
  fetchSearchCount: vi.fn(),
}));

vi.mock("@/hooks/use-auth", () => ({
  useAuth: () => ({ user: null, loading: false, session: null, authError: null }),
}));
// next/dynamic reste réel ; seule la carte Mapbox est neutralisée.
vi.mock("./MapPanel", () => ({ MapPanel: () => <div data-testid="map-panel" /> }));
vi.mock("next/navigation", () => ({
  usePathname: () => "/sales",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), back: vi.fn() }),
  // Comme Next : `history.replaceState` met `useSearchParams` à jour sans rechargement.
  useSearchParams: () => {
    const search = useSyncExternalStore(
      (listener) => {
        state.listeners.add(listener);
        return () => state.listeners.delete(listener);
      },
      () => window.location.search,
      () => "",
    );
    return new URLSearchParams(search);
  },
}));
vi.mock("@/lib/search/search-service", () => ({
  fetchSearchResults: state.fetchSearchResults,
  fetchSearchCount: state.fetchSearchCount,
  fetchSearchMapResults: vi.fn(async () => []),
}));

import { SalesPage } from "@/app/sales/sales-page";
import { showResultsViewLabelsAt } from "@/test/results-view-labels-css";
import { readSearchTrail } from "@/lib/search/search-trail";
import {
  ANONYMOUS_PREVIEW_SCOPE,
  salesSearchCountQueryKey,
  salesSearchQueryKey,
} from "@/lib/search/catalog-placeholder";

const sales = Array.from({ length: 24 }, (_, index) => ({
  id: `sale-${index + 1}`,
  starting_price_eur: 50_000 + index * 1000,
  sale_venue_type: index === 0 ? "tribunal" : "notary",
  sale_verification_status: "verified",
  city: `Ville ${index + 1}`,
  department: "93",
  property_type: "apartment",
  sale_date: "2099-10-20T09:00:00Z",
  app_surface_m2: 50,
  media: [],
})) as unknown as AuctionSale[];

// Seule la requête en rem du point « lg » dit « écran large » : celle en px peut s'en écarter quand
// la taille de police du navigateur n'est pas de 16 px.
function setViewport(desktop: boolean) {
  window.matchMedia = ((query: string) => ({
    matches: desktop && query === "(min-width: 64rem)",
    media: query,
    onchange: null,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
    dispatchEvent: () => false,
  })) as typeof window.matchMedia;
}

function renderSales(url: string, desktop = true) {
  window.history.replaceState(null, "", url);
  setViewport(desktop);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(salesSearchQueryKey("[]", ANONYMOUS_PREVIEW_SCOPE), sales);
  client.setQueryData(salesSearchCountQueryKey("[]", ANONYMOUS_PREVIEW_SCOPE), 100);
  return render(
    <QueryClientProvider client={client}>
      <SalesPage serverSeeded />
    </QueryClientProvider>,
  );
}

const currentParams = () => new URLSearchParams(window.location.search);

beforeEach(() => {
  state.fetchSearchResults.mockReset().mockResolvedValue(sales);
  state.fetchSearchCount.mockReset().mockResolvedValue(100);
  // Comme Next : `useSearchParams` suit l'adresse réécrite (saisie) ou ajoutée à l'historique (choix).
  for (const method of ["replaceState", "pushState"] as const) {
    const write = window.history[method].bind(window.history);
    vi.spyOn(window.history, method).mockImplementation((...args) => {
      write(...args);
      act(() => state.listeners.forEach((listener) => listener()));
    });
  }
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/");
});

describe("/sales : choix Cartes / Liste (Tableau sur écran large)", () => {
  let restoreLabels: (() => void) | undefined;
  /** Les libellés de la bascule tels que le CSS les montre à cette largeur (voir le module). */
  function renderAt(url: string, desktop: boolean) {
    restoreLabels = showResultsViewLabelsAt(desktop ? "desktop" : "mobile");
    return renderSales(url, desktop);
  }
  afterEach(() => restoreLabels?.());

  const pressed = (name: string) =>
    screen
      .getByRole("group", { name: "Affichage des résultats" })
      .querySelector(`button[aria-pressed="true"]`) === screen.getByRole("button", { name });
  const denseList = () => screen.queryByRole("list", { name: "Résultats en liste" });

  it("affiche les cartes par défaut, avec le sélecteur sur Cartes", () => {
    renderAt("/sales", true);
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.getAllByRole("article")).toHaveLength(sales.length);
    expect(pressed("Cartes")).toBe(true);
    expect(screen.getByRole("button", { name: "Tableau" }).getAttribute("aria-pressed")).toBe(
      "false",
    );
  });

  it("bascule en tableau sur écran large, écrit « list » dans l'adresse et rétablit les cartes", async () => {
    renderAt("/sales?city=Lyon", true);
    fireEvent.click(screen.getByRole("button", { name: "Tableau" }));

    expect(await screen.findByRole("table")).toBeTruthy();
    expect(screen.queryAllByRole("article")).toHaveLength(0);
    expect(denseList()).toBeNull();
    expect(currentParams().get("view")).toBe("list");
    expect(currentParams().get("city")).toBe("Lyon");
    expect(pressed("Tableau")).toBe(true);
    // Les mêmes annonces, une ligne chacune.
    await waitFor(() =>
      expect(
        within(screen.getAllByRole("rowgroup")[1]).getAllByRole("link", { name: /^Voir / }),
      ).toHaveLength(sales.length),
    );

    fireEvent.click(screen.getByRole("button", { name: "Cartes" }));
    await waitFor(() => expect(screen.queryByRole("table")).toBeNull());
    expect(screen.getAllByRole("article")).toHaveLength(sales.length);
    expect(currentParams().has("view")).toBe(false);
    expect(currentParams().get("city")).toBe("Lyon");
  });

  it("bascule en liste dense sur mobile : une ligne par annonce, ni cartes ni tableau", async () => {
    renderAt("/sales?city=Lyon&sort=price_asc", false);
    expect(screen.queryByRole("button", { name: "Tableau" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Liste" }));

    const list = await screen.findByRole("list", { name: "Résultats en liste" });
    // Lyon n'est pas la recherche semée : ses lignes arrivent après le squelette de la liste.
    await waitFor(() =>
      expect(within(list).getAllByRole("link", { name: /^Voir / })).toHaveLength(sales.length),
    );
    expect(screen.queryAllByRole("article")).toHaveLength(0);
    expect(screen.queryByRole("table")).toBeNull();
    expect(currentParams().get("view")).toBe("list");
    expect(currentParams().get("city")).toBe("Lyon");
    expect(currentParams().get("sort")).toBe("price_asc");
    expect(pressed("Liste")).toBe(true);
    // Une seule vue rendue : chaque ancre `sale-card-<id>` existe une fois.
    for (const sale of sales) {
      expect(document.querySelectorAll(`[id="sale-card-${sale.id}"]`)).toHaveLength(1);
    }
  });

  it("rouvre directement la liste depuis une adresse partagée, ancienne valeur « table » comprise", async () => {
    for (const url of ["/sales?view=list&sort=price_asc", "/sales?view=table&sort=price_asc"]) {
      renderAt(url, true);
      expect(await screen.findByRole("table")).toBeTruthy();
      expect(pressed("Tableau")).toBe(true);
      cleanup();
      restoreLabels?.();

      renderAt(url, false);
      expect(await screen.findByRole("list", { name: "Résultats en liste" })).toBeTruthy();
      expect(screen.queryByRole("table")).toBeNull();
      expect(screen.queryAllByRole("article")).toHaveLength(0);
      expect(pressed("Liste")).toBe(true);
      cleanup();
      restoreLabels?.();
    }
  });

  it.each([true, false])(
    "ne relance aucune recherche en changeant d'affichage (écran large : %s)",
    async (desktop) => {
      renderAt("/sales", desktop);
      fireEvent.click(screen.getByRole("button", { name: desktop ? "Tableau" : "Liste" }));
      await (desktop
        ? screen.findByRole("table")
        : screen.findByRole("list", { name: "Résultats en liste" }));
      fireEvent.click(screen.getByRole("button", { name: "Cartes" }));
      await waitFor(() => expect(screen.getAllByRole("article")).toHaveLength(sales.length));
      expect(state.fetchSearchResults).not.toHaveBeenCalled();
      // Seul le comptage « cette semaine » du titre (non semé dans ce test) a pu partir, une fois.
      const searchCounts = state.fetchSearchCount.mock.calls.filter(
        ([args]) => !(args as { search: { minSaleDate?: string } }).search.minSaleDate,
      );
      expect(searchCounts).toHaveLength(0);
      expect(state.fetchSearchCount.mock.calls.length).toBeLessThanOrEqual(1);
    },
  );

  it("réutilise le tri existant et garde la liste quand le tri change", async () => {
    renderAt("/sales?view=list", false);
    await screen.findByRole("list", { name: "Résultats en liste" });
    fireEvent.change(screen.getByRole("combobox", { name: "Tri" }), {
      target: { value: "price_asc" },
    });
    await waitFor(() => expect(currentParams().get("sort")).toBe("price_asc"));
    expect(currentParams().get("view")).toBe("list");
    expect(denseList()).toBeTruthy();
  });

  it("trie la recherche par les en-têtes du tableau, en accord avec le menu « Tri »", async () => {
    renderAt("/sales?view=list", true);
    const table = await screen.findByRole("table");
    const price = await within(table).findByRole("button", {
      name: "Prix, trier par ordre croissant",
    });
    act(() => price.focus());
    fireEvent.click(price);

    await waitFor(() => expect(currentParams().get("sort")).toBe("price_asc"));
    expect(currentParams().get("view")).toBe("list");
    expect((screen.getByRole("combobox", { name: "Tri" }) as HTMLSelectElement).value).toBe(
      "price_asc",
    );
    expect(price.closest("th")?.getAttribute("aria-sort")).toBe("ascending");
    expect(document.activeElement).toBe(price);
    await waitFor(() =>
      expect(state.fetchSearchResults).toHaveBeenCalledWith(
        expect.objectContaining({ search: expect.objectContaining({ sort: "price_asc" }) }),
      ),
    );
    await waitFor(() =>
      expect(
        screen.getByRole("region", { name: "Résultats de recherche" }).getAttribute("aria-busy"),
      ).toBe("false"),
    );
    expect(document.activeElement).toBe(price);

    // Le menu change le même tri : les en-têtes le suivent.
    fireEvent.change(screen.getByRole("combobox", { name: "Tri" }), {
      target: { value: "newest" },
    });
    await waitFor(() => expect(currentParams().get("sort")).toBe("newest"));
    const date = within(table).getByRole("button", { name: /^Date de vente,/ });
    expect(date.closest("th")?.getAttribute("aria-sort")).toBe("descending");
    expect(price.closest("th")?.getAttribute("aria-sort")).toBe("none");
  });

  it.each(["beds_desc", "distance"])(
    "aperçu sans adresse : « sort=%s », que la liste n'applique pas, s'affiche « Mieux renseignées d’abord »",
    async (sort) => {
      renderAt("/sales?view=list&sort=price_asc", true);
      const table = await screen.findByRole("region", { name: "Résultats sous forme de tableau" });
      // Retour dans l'historique vers une adresse qui porte ce tri.
      window.history.pushState(null, "", `/sales?view=list&sort=${sort}`);

      const menu = screen.getByRole("combobox", { name: "Tri" }) as HTMLSelectElement;
      await waitFor(() => expect(menu.value).toBe("relevance"));
      const sorted = within(table)
        .getAllByRole("columnheader")
        .filter((th) => th.hasAttribute("aria-sort"))
        .map((th) => th.getAttribute("aria-sort"));
      expect(sorted).toEqual(["none", "none", "none"]);
      // Le tri n'a pas été choisi par un en-tête : rien n'est annoncé.
      expect(within(table).getByRole("status").textContent).toBe("");
    },
  );

  it("revient à la première page quand un en-tête change le tri, et y garde le focus", async () => {
    // Changement de page : la page remonte en haut des résultats (jsdom n'a pas `scrollIntoView`).
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;
    onTestFinished(() => {
      Reflect.deleteProperty(Element.prototype, "scrollIntoView");
    });
    renderAt("/sales?view=list&page=2", true);
    const table = await screen.findByRole("table");
    const surface = await within(table).findByRole("button", { name: /^Surface,/ });
    act(() => surface.focus());
    fireEvent.click(surface);

    await waitFor(() => expect(currentParams().get("sort")).toBe("sqft_desc"));
    expect(currentParams().has("page")).toBe(false);
    await waitFor(() => expect(scrollIntoView).toHaveBeenCalled());
    expect(document.activeElement).toBe(surface);

    // La pagination, elle, porte toujours le focus en haut des résultats.
    const next = screen
      .getAllByRole("link")
      .find((link) => (link.getAttribute("href") ?? "").includes("page=2"));
    fireEvent.click(next!);
    await waitFor(() => expect(document.activeElement?.id).toBe("sales-results"));
  });

  describe("tri depuis une page suivante, liste encore en chargement", () => {
    /** Les lectures suivantes attendent `release()`. */
    function holdReads() {
      const pending: Array<() => void> = [];
      state.fetchSearchResults.mockImplementation(
        () => new Promise((resolve) => pending.push(() => resolve(sales))),
      );
      return () => pending.splice(0).forEach((resolve) => resolve());
    }
    const scrollIntoView = vi.fn();
    beforeEach(() => {
      scrollIntoView.mockReset();
      Element.prototype.scrollIntoView = scrollIntoView;
    });
    afterEach(() => {
      Reflect.deleteProperty(Element.prototype, "scrollIntoView");
    });
    const busy = () =>
      screen.getByRole("region", { name: "Résultats de recherche" }).getAttribute("aria-busy");

    it("un second tri avant la fin du chargement garde aussi le focus, sur le menu", async () => {
      renderAt("/sales?view=list&page=2", true);
      const table = await screen.findByRole("table");
      await waitFor(() => expect(busy()).toBe("false"));
      const release = holdReads();
      const surface = await within(table).findByRole("button", { name: /^Surface,/ });
      act(() => surface.focus());
      fireEvent.click(surface);
      await waitFor(() => expect(currentParams().has("page")).toBe(false));

      const menu = screen.getByRole("combobox", { name: "Tri" });
      act(() => menu.focus());
      fireEvent.change(menu, { target: { value: "price_asc" } });
      await waitFor(() => expect(currentParams().get("sort")).toBe("price_asc"));
      await act(async () => release());
      await waitFor(() => expect(busy()).toBe("false"));
      await act(async () => release());

      await waitFor(() => expect(scrollIntoView).toHaveBeenCalled());
      expect(document.activeElement).toBe(menu);
    });

    it("revenu à sa page avant la fin du chargement, la pagination suivante porte le focus en haut", async () => {
      renderAt("/sales?view=list&page=3", true);
      const table = await screen.findByRole("table");
      await waitFor(() => expect(busy()).toBe("false"));
      const release = holdReads();
      fireEvent.click(await within(table).findByRole("button", { name: /^Surface,/ }));
      await waitFor(() => expect(currentParams().has("page")).toBe(false));
      // Retour dans l'historique vers la page 3 avant la fin du chargement.
      window.history.pushState(null, "", "/sales?view=list&page=3");
      await act(async () => release());
      state.fetchSearchResults.mockResolvedValue(sales);
      await waitFor(() => expect(busy()).toBe("false"));

      const next = screen
        .getAllByRole("link")
        .find((link) => (link.getAttribute("href") ?? "").includes("page=4"));
      fireEvent.click(next!);
      await waitFor(() => expect(currentParams().get("page")).toBe("4"));
      await waitFor(() => expect(document.activeElement?.id).toBe("sales-results"));
    });
  });

  it("garde la liste dans les liens de pagination et dans le retour des fiches", async () => {
    renderAt("/sales?view=list", false);
    await screen.findByRole("list", { name: "Résultats en liste" });
    const next = screen
      .getAllByRole("link")
      .find((link) => (link.getAttribute("href") ?? "").includes("page=2"));
    expect(new URLSearchParams(next?.getAttribute("href")?.split("?")[1]).get("view")).toBe("list");
    const fiche = screen.getAllByRole("link", { name: /^Voir / })[0];
    // Pas de ?from= dans le HTML du serveur : l'origine s'ajoute dès que le lien est approché.
    expect(fiche.getAttribute("href")).not.toContain("from=");
    fireEvent.pointerEnter(fiche);
    expect(decodeURIComponent(fiche.getAttribute("href") ?? "")).toContain("view=list");
  });

  it("reste en cartes sur mobile sans « view » dans l'adresse, avec la bascule visible", () => {
    renderAt("/sales", false);
    expect(denseList()).toBeNull();
    expect(screen.getAllByRole("article")).toHaveLength(sales.length);
    expect(pressed("Cartes")).toBe(true);
    expect(screen.getByRole("button", { name: "Liste" }).getAttribute("aria-pressed")).toBe(
      "false",
    );
  });
});

describe("/sales : vue « Agenda », les ventes regroupées par jour", () => {
  let restoreLabels: (() => void) | undefined;
  function renderAt(url: string, desktop: boolean) {
    restoreLabels = showResultsViewLabelsAt(desktop ? "desktop" : "mobile");
    return renderSales(url, desktop);
  }
  afterEach(() => restoreLabels?.());
  const sortMenu = () =>
    screen.queryByRole("combobox", { name: "Tri" }) as HTMLSelectElement | null;
  const busy = () =>
    screen.getByRole("region", { name: "Résultats de recherche" }).getAttribute("aria-busy");
  const scrollIntoView = vi.fn();
  beforeEach(() => {
    scrollIntoView.mockReset();
    Element.prototype.scrollIntoView = scrollIntoView;
  });
  afterEach(() => {
    Reflect.deleteProperty(Element.prototype, "scrollIntoView");
  });

  it.each([true, false])(
    "écrit view=agenda et le tri par date en une seule entrée d'historique, sans menu « Tri », focus gardé (écran large : %s)",
    async (desktop) => {
      renderAt("/sales?city=Lyon&sort=price_asc&page=2", desktop);
      await waitFor(() => expect(busy()).toBe("false"));
      const pushes = vi.mocked(window.history.pushState).mock.calls.length;
      const replaces = vi.mocked(window.history.replaceState).mock.calls.length;
      const agenda = screen.getByRole("button", { name: "Agenda" });
      act(() => agenda.focus());
      fireEvent.click(agenda);

      const params = currentParams();
      expect(params.get("view")).toBe("agenda");
      expect(params.get("sort")).toBe("sale_date_asc");
      expect(params.get("city")).toBe("Lyon");
      // Un nouveau tri : retour à la première page, comme un tri choisi dans le menu.
      expect(params.has("page")).toBe(false);
      expect(vi.mocked(window.history.pushState).mock.calls.length).toBe(pushes + 1);
      expect(vi.mocked(window.history.replaceState).mock.calls.length).toBe(replaces);
      expect(agenda.getAttribute("aria-pressed")).toBe("true");
      expect(sortMenu()).toBeNull();
      expect(screen.queryByText("Trier")).toBeNull();

      await waitFor(() =>
        expect(state.fetchSearchResults).toHaveBeenCalledWith(
          expect.objectContaining({
            search: expect.objectContaining({ city: "Lyon", sort: "sale_date_asc" }),
          }),
        ),
      );
      const day = await screen.findByRole("heading", { level: 3, name: /^mardi 20 octobre 2099/ });
      expect(day.textContent).toBe("mardi 20 octobre 2099 · 24 ventes sur cette page");
      await waitFor(() => expect(busy()).toBe("false"));
      // La liste s'est rechargée sous le bouton : le focus y est resté.
      expect(document.activeElement).toBe(agenda);
      expect(screen.queryByRole("table")).toBeNull();
      expect(screen.queryAllByRole("article")).toHaveLength(0);

      // Retour aux cartes : le tri par date reste, et le menu revient pour le montrer.
      fireEvent.click(screen.getByRole("button", { name: "Cartes" }));
      expect(currentParams().has("view")).toBe(false);
      expect(currentParams().get("sort")).toBe("sale_date_asc");
      expect(sortMenu()?.value).toBe("sale_date_asc");
    },
  );

  it("ouverte avec un autre tri, l'adresse en agenda est corrigée et la recherche triée par date", async () => {
    renderAt("/sales?view=agenda&sort=price_asc&city=Lyon", false);
    await waitFor(() => expect(currentParams().get("sort")).toBe("sale_date_asc"));
    expect(currentParams().get("view")).toBe("agenda");
    expect(currentParams().get("city")).toBe("Lyon");
    expect(
      await screen.findByRole("heading", { level: 3, name: /^mardi 20 octobre 2099/ }),
    ).toBeTruthy();
    expect(sortMenu()).toBeNull();
    await waitFor(() => expect(busy()).toBe("false"));
    // Une seule lecture, déjà triée par date : pas une première au tri de l'adresse, puis une autre.
    expect(state.fetchSearchResults).toHaveBeenCalledTimes(1);
    expect(state.fetchSearchResults.mock.calls[0][0]).toMatchObject({
      search: { city: "Lyon", sort: "sale_date_asc" },
    });
  });

  it("le retour arrière après le choix de l'agenda rend l'affichage, le tri et la page d'avant", async () => {
    renderAt("/sales?city=Lyon&sort=price_asc&page=2", false);
    await waitFor(() => expect(busy()).toBe("false"));
    fireEvent.click(screen.getByRole("button", { name: "Agenda" }));
    await screen.findByRole("heading", { level: 3, name: /^mardi 20 octobre 2099/ });

    // Comme Next : `popstate` remet l'adresse d'avant dans `useSearchParams`.
    const popped = new Promise((resolve) =>
      window.addEventListener("popstate", resolve, { once: true }),
    );
    window.history.back();
    await popped;
    act(() => state.listeners.forEach((listener) => listener()));

    expect(Object.fromEntries(currentParams())).toEqual({
      city: "Lyon",
      sort: "price_asc",
      page: "2",
    });
    await waitFor(() => expect(busy()).toBe("false"));
    expect(screen.getByRole("button", { name: "Cartes" }).getAttribute("aria-pressed")).toBe(
      "true",
    );
    expect(sortMenu()?.value).toBe("price_asc");
    expect(screen.queryByRole("heading", { level: 3, name: /^mardi 20 octobre 2099/ })).toBeNull();
    // Les ventes de la page 2 au prix croissant, gardées en cache : en cartes, page 2 marquée.
    expect(screen.getAllByRole("article")).toHaveLength(24);
    const pagination = screen.getByRole("navigation", { name: "Pagination des ventes" });
    expect(pagination.querySelector('[aria-current="page"]')?.textContent).toBe(
      "Page 2, page actuelle",
    );
  });

  it("dit « sur cette page » quand le total n'est pas encore connu et que la page est pleine", async () => {
    state.fetchSearchCount.mockReturnValue(new Promise(() => undefined));
    renderAt("/sales?view=agenda", false);
    const day = await screen.findByRole("heading", { level: 3, name: /^mardi 20 octobre 2099/ });
    expect(day.textContent).toBe("mardi 20 octobre 2099 · 24 ventes sur cette page");
  });

  it("note pour la fiche les ventes dans l'ordre de l'agenda, jour après jour", async () => {
    const dated = (index: number, sale_date: string | null) => ({ ...sales[index], sale_date });
    // Lues dans un autre ordre que celui des jours (une date retenue, par exemple, part en fin).
    state.fetchSearchResults.mockResolvedValue([
      dated(0, "2099-10-21T09:00:00Z"),
      dated(1, null),
      dated(2, "2099-10-20T09:00:00Z"),
      dated(3, "2099-10-21T14:00:00Z"),
    ]);
    renderAt("/sales?view=agenda", false);
    await screen.findByRole("heading", { level: 3, name: /^mercredi 21 octobre 2099/ });
    await waitFor(() => expect(busy()).toBe("false"));
    const shown = [...document.querySelectorAll('[id^="sale-card-"]')].map((node) =>
      node.id.replace("sale-card-", ""),
    );
    expect(shown).toEqual(["sale-3", "sale-1", "sale-4", "sale-2"]);
    await waitFor(() => expect(JSON.parse(readSearchTrail() ?? "{}").saleIds).toEqual(shown));
  });

  it("lit la dernière vue d'une adresse au `view` répété, comme la recherche, et n'en garde qu'une", async () => {
    renderAt("/sales?view=agenda&view=list&sort=price_asc", false);
    await waitFor(() => expect(currentParams().toString()).toBe("view=list&sort=price_asc"));
    await waitFor(() => expect(busy()).toBe("false"));
    expect(screen.getByRole("button", { name: "Liste" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.queryByRole("heading", { level: 3 })).toBeNull();
    expect(sortMenu()?.value).toBe("price_asc");
    for (const [args] of state.fetchSearchResults.mock.calls) {
      expect((args as { search: { sort?: string } }).search.sort).toBe("price_asc");
    }
  });

  it("garde l'agenda dans les liens de pagination", async () => {
    renderAt("/sales?view=agenda", false);
    await screen.findByRole("heading", { level: 3, name: /^mardi 20 octobre 2099/ });
    const next = screen
      .getAllByRole("link")
      .find((link) => (link.getAttribute("href") ?? "").includes("page=2"));
    const params = new URLSearchParams(next?.getAttribute("href")?.split("?")[1]);
    expect(params.get("view")).toBe("agenda");
    expect(params.get("sort")).toBe("sale_date_asc");
  });
});

describe("/sales : la carte du bureau ne démarre qu'au premier geste", () => {
  it("réserve le cadre de la carte avec un aperçu et un bouton nommé, sans charger la carte", async () => {
    renderSales("/sales");
    // Premier affichage : la liste est là, la carte n'est pas initialisée. Le module de la carte
    // (simulé) se chargerait en quelques millisecondes si rien ne le différait.
    expect(screen.getAllByRole("article")).toHaveLength(sales.length);
    const preview = screen.getByTestId("map-preview");
    expect(within(preview).getByRole("button", { name: "Afficher la carte" })).toBeTruthy();
    expect(screen.queryByText("Chargement de la carte")).toBeNull();

    // Ni inactivité du navigateur ni minuteur ne la lancent (l'ancien repli était de 300 ms,
    // le plafond de 5 s).
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(screen.queryByTestId("map-panel")).toBeNull();
    expect(screen.getByTestId("map-preview")).toBeTruthy();
  });

  it.each(["pointerDown", "wheel", "touchStart"] as const)(
    "démarre la carte au premier geste (%s)",
    async (gesture) => {
      renderSales("/sales");
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(screen.queryByTestId("map-panel")).toBeNull();

      // Le geste doit se faire dans la zone de la carte (défiler la liste ne la démarre pas).
      fireEvent[gesture](screen.getByTestId("map-preview"));
      // 2 s : le geste ne coûte que quelques ms au calme, mais la machine peut être très chargée (CI,
      // autres chantiers) ; 500 ms échouait par intermittence sans rien révéler du comportement.
      expect(await screen.findByTestId("map-panel", undefined, { timeout: 20_000 })).toBeTruthy();
      expect(screen.queryByTestId("map-preview")).toBeNull();
    },
  );

  it("ne démarre pas la carte à Tab ni à une touche : le focus reste sur le bouton", async () => {
    renderSales("/sales");
    const button = screen.getByRole("button", { name: "Afficher la carte" });
    act(() => button.focus());
    fireEvent.keyDown(button, { key: "Tab" });
    fireEvent.keyDown(window, { key: "ArrowDown" });
    fireEvent.focus(screen.getByTestId("map-preview"));
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(screen.queryByTestId("map-panel")).toBeNull();
    expect(document.activeElement).toBe(button);
  });

  it("démarre la carte au clic sur « Afficher la carte », avec le focus sur la carte", async () => {
    renderSales("/sales");
    fireEvent.click(screen.getByRole("button", { name: "Afficher la carte" }));
    expect(await screen.findByTestId("map-panel")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Afficher la carte" })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("region", { name: "Carte des ventes" }));
    expect(screen.getByText("Carte affichée")).toBeTruthy();
  });

  it("ne démarre pas la carte au survol, même prolongé, ni à un geste hors de sa zone", async () => {
    renderSales("/sales");
    const preview = screen.getByTestId("map-preview");
    fireEvent.pointerEnter(preview);
    fireEvent.mouseOver(preview);
    fireEvent.wheel(window);
    fireEvent.wheel(screen.getAllByRole("article")[0]);
    fireEvent.pointerDown(screen.getAllByRole("article")[0]);
    await new Promise((resolve) => setTimeout(resolve, 800));
    expect(screen.queryByTestId("map-panel")).toBeNull();
    expect(screen.getByTestId("map-preview")).toBeTruthy();
  });

  it("ne démarre aucune carte sur mobile : la figure de la France n'a que son bouton", async () => {
    renderSales("/sales", false);
    await new Promise((resolve) => setTimeout(resolve, 400));
    fireEvent.pointerDown(window);
    expect(screen.queryByTestId("map-panel")).toBeNull();
    expect(screen.queryByTestId("map-preview")).toBeNull();
    expect(screen.getByRole("button", { name: "Afficher la carte" })).toBeTruthy();
    expect(screen.queryByText("Chargement de la carte")).toBeNull();
  });
});

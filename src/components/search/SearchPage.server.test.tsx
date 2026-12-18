// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import type { AuctionSale } from "@/lib/types";

const auth = vi.hoisted(() => ({ loading: true, user: null as null | { id: string } }));
const address = vi.hoisted(() => ({ query: "" }));

vi.mock("@/hooks/use-auth", () => ({
  useAuth: () => ({ user: auth.user, loading: auth.loading, session: null, authError: null }),
}));
// Les vues compactes (`?view=list`) sont rendues par le serveur, comme `next/dynamic` le fait ;
// les autres morceaux à la demande restent vides.
vi.mock("next/dynamic", async () => {
  const compact = await import("./CompactResults");
  return {
    default: (loader: () => unknown) =>
      String(loader).includes("CompactResults") ? compact.CompactResults : () => null,
  };
});
vi.mock("next/navigation", () => ({
  usePathname: () => "/sales",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), back: vi.fn() }),
  useSearchParams: () => new URLSearchParams(address.query),
}));

import { SearchPage } from "./SearchPage";
import { SalesPage } from "@/app/sales/sales-page";
import { SMOOTH_SCROLL_SETTLE_MS } from "./scroll-to-sale-card";
import {
  ANONYMOUS_PREVIEW_SCOPE,
  salesSearchCountQueryKey,
  salesSearchQueryKey,
} from "@/lib/search/catalog-placeholder";
import { upcomingWeekScope } from "@/lib/search/sales-week";
import { salesSearchSignature, type SalesSearchParams } from "@/lib/search/search-url-state";

const sales = Array.from({ length: 24 }, (_, index) => ({
  id: `00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
  starting_price_eur: 50_000 + index * 1000,
  sale_venue_type: "tribunal",
  sale_verification_status: "verified",
  city: "Romainville",
  department: "93",
  property_type: "apartment",
  sale_date: "2099-10-20T09:00:00Z",
  app_surface_m2: 50,
  media: [],
})) as unknown as AuctionSale[];

/** Texte du h1 du HTML, lu par le parseur du navigateur (balises et commentaires de React ignorés). */
function headingText(html: string): string {
  const doc = new DOMParser().parseFromString(html, "text/html");
  return (doc.querySelector("h1")?.textContent ?? "").replace(/\s+/g, " ").trim();
}

function seededClient(search: SalesSearchParams = {}) {
  const client = new QueryClient();
  const signature = salesSearchSignature(search);
  client.setQueryData(salesSearchQueryKey(signature, ANONYMOUS_PREVIEW_SCOPE), sales);
  client.setQueryData(salesSearchCountQueryKey(signature, ANONYMOUS_PREVIEW_SCOPE), 2276);
  return client;
}

/**
 * Rend la page côté serveur, puis l'hydrate dans le document. Sous React 19, un écart d'hydratation
 * ne passe pas par `console.error` : il arrive à `onRecoverableError`, relevé dans `recoverable`.
 * `desktop` : seule la requête « écran large » de la page (`64rem`) est vraie.
 * La page lit elle-même sa recherche dans l'adresse `query` (`SalesPage`) ; ses ventes sont semées
 * sous la recherche `seed`, écrite à la main : si la page en lit une autre, elle n'a pas de ventes.
 */
async function hydrateServerHtml({
  query,
  desktop,
  seed = {},
}: {
  query: string;
  desktop: boolean;
  seed?: SalesSearchParams;
}) {
  auth.loading = true;
  address.query = query;
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: (media: string) => ({
      matches: desktop && media === "(min-width: 64rem)",
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }),
  });
  const tree = (client: QueryClient) => (
    <QueryClientProvider client={client}>
      <SalesPage serverSeeded />
    </QueryClientProvider>
  );
  const html = renderToString(tree(seededClient(seed)));
  const container = document.createElement("div");
  container.innerHTML = html;
  document.body.append(container);
  const recoverable: unknown[] = [];
  let root!: ReturnType<typeof hydrateRoot>;
  await act(async () => {
    root = hydrateRoot(container, tree(seededClient(seed)), {
      onRecoverableError: (error) => recoverable.push(error),
    });
  });
  return {
    html,
    container,
    recoverable,
    unmount: async () => {
      await act(async () => root.unmount());
      container.remove();
      address.query = "";
    },
  };
}

describe("SearchPage rendered on the server", () => {
  it("contains the listings and a link to every sale in the HTML itself", () => {
    auth.loading = true;
    const html = renderToString(
      <QueryClientProvider client={seededClient()}>
        <SearchPage search={{}} serverSeeded />
      </QueryClientProvider>,
    );
    const links = new Set(html.match(/href="\/sales\/[0-9a-f-]{36}(?:\?[^"]*)?"/g));
    expect(links.size).toBe(24);
    expect(html.match(/<h1/g)).toHaveLength(1);
    // Le titre en phrase porte déjà le total servi par le serveur.
    expect(headingText(html)).toMatch(/^2\s?276 ventes immobilières aux enchères à venir\.$/);
    expect(html).toMatch(/2\s?276 annonces/);
  });

  it("dit dans le titre du HTML combien de ventes ont lieu cette semaine, quand le serveur l'a compté", () => {
    const client = seededClient();
    const week = upcomingWeekScope({}, "2026-11-06");
    if (week.kind !== "count") throw new Error("semaine attendue");
    client.setQueryData(
      salesSearchCountQueryKey(salesSearchSignature(week.search), ANONYMOUS_PREVIEW_SCOPE),
      41,
    );
    const html = renderToString(
      <QueryClientProvider client={client}>
        <SearchPage search={{}} serverSeeded serverToday="2026-11-06" />
      </QueryClientProvider>,
    );
    expect(headingText(html)).toMatch(
      /^2\s?276 ventes immobilières aux enchères à venir, dont 41 cette semaine\.$/,
    );
  });

  it("does not shift the layout when the media query resolves", () => {
    const html = renderToString(
      <QueryClientProvider client={seededClient()}>
        <SearchPage search={{}} serverSeeded />
      </QueryClientProvider>,
    );
    // Columns are decided by CSS breakpoints, not by a JavaScript media query.
    expect(html).toMatch(/grid-cols-1 lg:grid-cols-\[/);
    expect(html).toContain('class="relative hidden');
  });

  it("falls back to the skeleton when the server could not seed the page", () => {
    auth.loading = true;
    const html = renderToString(
      <QueryClientProvider client={new QueryClient()}>
        <SearchPage search={{}} />
      </QueryClientProvider>,
    );
    expect(html).not.toMatch(/href="\/sales\/[0-9a-f-]{36}(?:\?[^"]*)?"/);
  });

  it("rend la liste dense d'une adresse ?view=list dans le HTML et l'hydrate sans écart", async () => {
    const page = await hydrateServerHtml({ query: "view=list", desktop: false });
    // Le serveur ne connaît pas la largeur : la liste dense, ni cartes ni tableau, une ancre par vente.
    expect(page.html).toContain('aria-label="Résultats en liste"');
    expect(page.html).not.toContain("<article");
    expect(page.html).not.toContain("<table");
    const anchors = page.html.match(/id="sale-card-[0-9a-f-]{36}"/g) ?? [];
    expect(anchors).toHaveLength(24);
    expect(new Set(anchors).size).toBe(24);

    expect(page.recoverable).toEqual([]);
    expect(
      page.container.querySelectorAll('ul[aria-label="Résultats en liste"] > li'),
    ).toHaveLength(24);
    await page.unmount();
  });

  it("?view=list sur écran large : liste dense dans le HTML, tableau après l'hydratation, sans écart", async () => {
    const page = await hydrateServerHtml({ query: "view=list", desktop: true });
    expect(page.html).toContain('aria-label="Résultats en liste"');
    expect(page.html).not.toContain("<table");

    expect(page.recoverable).toEqual([]);
    // Une seule vue après l'hydratation : le tableau, une ancre par vente.
    expect(page.container.querySelectorAll("table")).toHaveLength(1);
    expect(page.container.querySelector('ul[aria-label="Résultats en liste"]')).toBeNull();
    const ids = [...page.container.querySelectorAll('[id^="sale-card-"]')].map((node) => node.id);
    expect(ids).toHaveLength(24);
    expect(new Set(ids).size).toBe(24);
    await page.unmount();
  });

  it.each([false, true])(
    "rend l'agenda d'une adresse ?view=agenda dans le HTML et l'hydrate sans écart (écran large : %s)",
    async (desktop) => {
      // L'agenda impose son tri : la page lit (et le serveur sème) la recherche par date de vente.
      const page = await hydrateServerHtml({
        query: "view=agenda&sort=price_asc",
        desktop,
        seed: { sort: "sale_date_asc" },
      });
      // Démontée même si une attente échoue : le test suivant repart d'un document vide.
      onTestFinished(() => page.unmount());
      // Un jour, ses ventes en liste ; ni cartes ni tableau, une ancre par vente.
      expect(page.html).toContain('<time dateTime="2099-10-20">');
      expect(page.html).not.toContain("<article");
      expect(page.html).not.toContain("<table");
      expect(page.html.match(/id="sale-card-[0-9a-f-]{36}"/g) ?? []).toHaveLength(24);

      expect(page.recoverable).toEqual([]);
      const day = page.container.querySelector("h3");
      expect(day?.textContent).toBe("mardi 20 octobre 2099 · 24 ventes sur cette page");
      expect(page.container.querySelectorAll(`ul[aria-labelledby="${day?.id}"] > li`)).toHaveLength(
        24,
      );
      expect(page.container.querySelector("table")).toBeNull();
    },
  );

  it("retour de fiche (#sale-card-<id>) : défile jusqu'à la vente dans la vue restée affichée", async () => {
    const target = sales[10].id;
    const scrolled: string[] = [];
    const scrollIntoView = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(`${this.id} ${this.closest("table") ? "tableau" : "liste dense"}`);
    };
    try {
      for (const [desktop, view] of [
        [true, "tableau"],
        [false, "liste dense"],
      ] as const) {
        scrolled.length = 0;
        window.history.replaceState(null, "", `/sales?view=list#sale-card-${target}`);
        const page = await hydrateServerHtml({ query: "view=list", desktop });
        expect(scrolled).toEqual([`sale-card-${target} ${view}`]);
        await page.unmount();
        // Le recentrage de `scrollToSaleCard` part plus tard : il doit tomber ici, page démontée, et
        // non dans la vue suivante ni après que `scrollIntoView` est rendu.
        await new Promise((resolve) => setTimeout(resolve, SMOOTH_SCROLL_SETTLE_MS + 50));
      }
    } finally {
      Element.prototype.scrollIntoView = scrollIntoView;
      window.history.replaceState(null, "", "/");
    }
  });

  it("hydrates the server HTML without a mismatch", async () => {
    const page = await hydrateServerHtml({ query: "", desktop: false });
    expect(page.recoverable).toEqual([]);
    // Same listings before and after: hydration reuses the server rows, no skeleton in between.
    expect(
      new Set(page.container.innerHTML.match(/href="\/sales\/[0-9a-f-]{36}(?:\?[^"]*)?"/g)).size,
    ).toBe(24);
    expect(headingText(page.html)).toContain("ventes immobilières aux enchères à venir");
    await page.unmount();
  });
});

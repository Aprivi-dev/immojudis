import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ load: vi.fn(), count: vi.fn(), launchOffer: vi.fn() }));

vi.mock("@/lib/public-catalogue.server", () => ({
  loadInitialCatalogue: mocks.load,
  loadInitialCount: mocks.count,
}));
vi.mock("@/lib/launch-offer.server", () => ({ readLaunchOfferState: mocks.launchOffer }));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: null, loading: false }) }));
vi.mock("./sales-page", () => ({
  SalesPage: ({ serverSeeded }: { serverSeeded: boolean }) => (
    <main data-seeded={String(serverSeeded)}>
      <h1>Ventes immobilières aux enchères</h1>
      <LaunchOfferListBanner />
    </main>
  ),
}));
vi.mock("@tanstack/react-query", async () => {
  const actual =
    await vi.importActual<typeof import("@tanstack/react-query")>("@tanstack/react-query");
  return {
    ...actual,
    // Records the dehydrated state instead of rendering the client boundary.
    HydrationBoundary: ({ state, children }: { state: unknown; children: React.ReactNode }) => (
      <div data-state={JSON.stringify(state)}>{children}</div>
    ),
  };
});

import Page, { generateMetadata } from "./page";
import { LaunchOfferListBanner } from "@/components/search/LaunchOfferListBanner";
import { salesSearchCountQueryKey, salesSearchQueryKey } from "@/lib/search/catalog-placeholder";
import { salesSearchSignature } from "@/lib/search/search-url-state";

function hydratedQueries(html: string) {
  const raw = /data-state="([^"]*)"/.exec(html)![1].replaceAll("&quot;", '"');
  return (JSON.parse(raw) as { queries: Array<{ queryKey: unknown[]; state: { data: unknown } }> })
    .queries;
}

describe("/sales server page", () => {
  beforeEach(() => {
    mocks.load.mockReset();
    mocks.count.mockReset().mockResolvedValue(null);
    mocks.launchOffer.mockReset().mockResolvedValue({ active: false, degraded: false });
  });

  it("décide côté serveur de la bannière de l'essai : rien, pas même une hauteur, quand il est fermé", async () => {
    mocks.load.mockResolvedValue({ signature: "[]", items: [], count: 3 });
    const render = async () =>
      renderToStaticMarkup(await Page({ searchParams: Promise.resolve({}) }));

    expect(await render()).not.toContain("launch-offer-list-banner");
    mocks.launchOffer.mockResolvedValue({ active: true, degraded: false });
    expect(await render()).toContain('data-testid="launch-offer-list-banner"');
    // Base qui ne répond pas : la page n'attend que 1,5 s, puis fait comme pour un état illisible.
    vi.useFakeTimers();
    mocks.launchOffer.mockReturnValue(new Promise(() => undefined));
    const slow = render();
    await vi.advanceTimersByTimeAsync(1_500);
    vi.useRealTimers();
    expect(await slow).toContain("launch-offer-list-banner-placeholder");
    // État illisible : la hauteur reste réservée, le navigateur relit l'état.
    mocks.launchOffer.mockResolvedValue({ active: false, degraded: true });
    expect(await render()).toContain("launch-offer-list-banner-placeholder");
  });

  it("compte aussi les ventes des sept prochains jours pour le titre, sous la clé du comptage", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-06T10:00:00Z"));
    try {
      mocks.load.mockResolvedValue({ signature: '[["city","Pau"]]', items: [], count: 12 });
      mocks.count.mockResolvedValue(4);
      const html = renderToStaticMarkup(
        await Page({ searchParams: Promise.resolve({ city: "Pau", page: "2" }) }),
      );
      const week = {
        city: "Pau",
        minSaleDate: "2026-11-06",
        maxSaleDate: "2026-11-12",
      };
      expect(mocks.count).toHaveBeenCalledWith(expect.objectContaining(week));
      expect(mocks.count.mock.calls[0][0].page).toBeUndefined();
      const byKey = new Map(
        hydratedQueries(html).map((query) => [JSON.stringify(query.queryKey), query.state.data]),
      );
      expect(
        byKey.get(
          JSON.stringify(salesSearchCountQueryKey(salesSearchSignature(week), "anonymous:preview")),
        ),
      ).toBe(4);
    } finally {
      vi.useRealTimers();
    }
  });

  it("n'ajoute rien quand le comptage de la semaine échoue : le titre s'arrête au total", async () => {
    mocks.load.mockResolvedValue({ signature: "[]", items: [], count: 3 });
    mocks.count.mockResolvedValue(null);
    const html = renderToStaticMarkup(await Page({ searchParams: Promise.resolve({}) }));
    expect(hydratedQueries(html)).toHaveLength(2);
  });

  it("hands the first page to the browser under the keys the catalogue reads", async () => {
    mocks.load.mockResolvedValue({
      signature: "[]",
      items: [{ id: "a" }, { id: "b" }],
      count: 2276,
    });
    const html = renderToStaticMarkup(await Page({ searchParams: Promise.resolve({}) }));
    const queries = hydratedQueries(html);
    expect(queries).toHaveLength(2);
    const byKey = new Map(
      queries.map((query) => [JSON.stringify(query.queryKey), query.state.data]),
    );
    expect(byKey.get(JSON.stringify(salesSearchQueryKey("[]", "anonymous:preview")))).toEqual([
      { id: "a" },
      { id: "b" },
    ]);
    expect(byKey.get(JSON.stringify(salesSearchCountQueryKey("[]", "anonymous:preview")))).toBe(
      2276,
    );
    expect(html).toContain('data-seeded="true"');
    expect(html).toContain("<h1>Ventes immobilières aux enchères</h1>");
  });

  it("keeps the rows fresh from the moment of the render (a page built on demand is not cached)", async () => {
    mocks.load.mockResolvedValue({ signature: "[]", items: [{ id: "a" }], count: 1 });
    const before = Date.now();
    const html = renderToStaticMarkup(await Page({ searchParams: Promise.resolve({}) }));
    const raw = /data-state="([^"]*)"/.exec(html)![1].replaceAll("&quot;", '"');
    const updatedAt = (JSON.parse(raw) as { queries: Array<{ state: { dataUpdatedAt: number } }> })
      .queries[0].state.dataUpdatedAt;
    expect(updatedAt).toBeGreaterThanOrEqual(before);
    expect(updatedAt).toBeLessThanOrEqual(Date.now());
  });

  it("reads the filters of the URL on the server", async () => {
    mocks.load.mockResolvedValue(null);
    await Page({
      searchParams: Promise.resolve({ city: "Pau", maxPrice: "100000", q: ["a", "Pau"] }),
    });
    expect(mocks.load).toHaveBeenCalledWith(
      expect.objectContaining({ city: "Pau", maxPrice: 100000, query: "Pau" }),
    );
  });

  it("lit la dernière vue d'une adresse et le tri que l'agenda impose, comme le navigateur", async () => {
    mocks.load.mockResolvedValue(null);
    await Page({
      searchParams: Promise.resolve({ view: ["list", "agenda"], sort: "price_asc" }),
    });
    expect(mocks.load).toHaveBeenLastCalledWith(expect.objectContaining({ sort: "sale_date_asc" }));
    await Page({
      searchParams: Promise.resolve({ view: ["agenda", "list"], sort: "price_asc" }),
    });
    expect(mocks.load).toHaveBeenLastCalledWith(expect.objectContaining({ sort: "price_asc" }));
  });

  it("still renders when the database is unavailable: the browser takes over", async () => {
    mocks.load.mockResolvedValue(null);
    const html = renderToStaticMarkup(await Page({ searchParams: Promise.resolve({}) }));
    expect(hydratedQueries(html)).toHaveLength(0);
    expect(html).toContain('data-seeded="false"');
  });

  it("keeps that fallback in production too: only the static variant refuses an empty page", async () => {
    vi.stubEnv("NODE_ENV", "production");
    try {
      mocks.load.mockResolvedValue(null);
      const html = renderToStaticMarkup(await Page({ searchParams: Promise.resolve({}) }));
      expect(html).toContain('data-seeded="false"');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  describe("metadata", () => {
    const metadataFor = (params: Record<string, string | string[] | undefined> = {}) =>
      generateMetadata({ searchParams: Promise.resolve(params) });

    it("has an accented title and description, without the site name", async () => {
      const metadata = await metadataFor();
      expect(metadata.title).toBe("Ventes immobilières aux enchères en France");
      expect(String(metadata.description)).toMatch(
        /^Consultez les ventes immobilières aux enchères/,
      );
      expect(String(metadata.title)).not.toMatch(/immojudis/i);
      expect(metadata.alternates).toEqual({ canonical: "/sales" });
    });

    it("keeps the canonical /sales for the first page and for every filtered address", async () => {
      for (const params of [
        {},
        { page: "1" },
        { city: "Pau" },
        { city: "Pau", page: "2" },
        { sort: "price_asc", page: "3" },
        { minPrice: "50000", page: "2" },
        { limit: "50", page: "2" },
        { alerte: "demandee" },
        { city: "Pau", alerte: "demandee" },
      ]) {
        const metadata = await metadataFor(params);
        expect(metadata.alternates, JSON.stringify(params)).toEqual({ canonical: "/sales" });
        expect(metadata.title).toBe("Ventes immobilières aux enchères en France");
      }
    });

    it("gives page 2 and beyond of the unfiltered catalogue their own canonical and title", async () => {
      for (const page of ["2", "3", "10", "417"]) {
        const metadata = await metadataFor({ page });
        expect(metadata.alternates).toEqual({ canonical: `/sales?page=${page}` });
        expect(metadata.title).toEqual({
          absolute: `Ventes immobilières aux enchères en France - page ${page}`,
        });
        expect(metadata.openGraph).toMatchObject({ url: `/sales?page=${page}` });
        expect(String(metadata.description)).toContain(`Page ${page}.`);
      }
    });

    it("keeps the title within 60 characters, as the other pages", async () => {
      const metadata = await metadataFor({ page: "417" });
      expect((metadata.title as { absolute: string }).absolute.length).toBeLessThanOrEqual(60);
    });

    it("ignores a page the search cannot serve, a view choice and tracking parameters", async () => {
      // Beyond the last reachable page (offset above 10 000): nothing to index under that address.
      expect((await metadataFor({ page: "418" })).alternates).toEqual({ canonical: "/sales" });
      expect((await metadataFor({ page: "0" })).alternates).toEqual({ canonical: "/sales" });
      expect((await metadataFor({ page: "abc" })).alternates).toEqual({ canonical: "/sales" });
      // The results view and the tracking parameters are not filters of the catalogue.
      expect((await metadataFor({ page: "2", view: "table" })).alternates).toEqual({
        canonical: "/sales?page=2",
      });
      expect((await metadataFor({ page: "2", utm_source: "x" })).alternates).toEqual({
        canonical: "/sales?page=2",
      });
    });
  });
});

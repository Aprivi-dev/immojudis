import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const {
  getSalesForCompleteSearch: getSales,
  getSaleRowsByIds,
  getSalesCount,
  getSalesForSearch,
  getSaleMapPoints,
  rpc,
} = vi.hoisted(() => ({
  getSalesForCompleteSearch: vi.fn(),
  getSaleRowsByIds: vi.fn(),
  getSalesCount: vi.fn(),
  getSalesForSearch: vi.fn(),
  getSaleMapPoints: vi.fn(),
  rpc: vi.fn(),
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: { rpc },
}));

vi.mock("@/lib/queries", () => ({
  getSalesForCompleteSearch: getSales,
  getSaleRowsByIds,
  getSalesForSearch,
  getSalesCount,
  getSaleMapPoints,
}));

import { buildMapboxSaleFeatureCollection } from "@/lib/mapbox-sales";
import { forgetRememberedPhotoMirrors } from "@/lib/photo-mirror";
import { SEARCH_SCAN_COLUMNS } from "@/lib/sale-views";
import { retryUnlessRefused } from "@/lib/query-retry";
import {
  OUT_OF_RANGE_MESSAGE,
  SearchRejectedError,
  isOutOfRangeSearchError,
} from "./search-errors";
import {
  fetchSearchCount,
  fetchSearchMapResults,
  fetchSearchPhotoMirrors,
  fetchSearchResults,
} from "./search-service";
import type { SalesSearchParams } from "./search-url-state";

// Colonnes de la carte de résultat relues pour la page d'un balayage : aucune par défaut.
beforeEach(() => {
  getSaleRowsByIds.mockReset().mockResolvedValue([]);
});

describe("public preview search service", () => {
  const PHOTO = "https://www.licitor.com/photos/maison.jpg";
  const PHOTO_B = "https://www.vench.fr/vignettes/v1.jpg";
  const mirror = {
    path640: "s/abc-640.webp",
    path1600: "s/abc-1600.webp",
    width: 1600,
    height: 1200,
  };
  const publicSales = [
    {
      id: "a",
      starting_price_eur: 90000,
      city: "Bordeaux",
      department: "33",
      app_surface_m2: 60,
      latitude: 44.84,
      longitude: -0.58,
      media: [{ type: "image", url: PHOTO }],
    },
    { id: "b", starting_price_eur: 120000, city: "Pau", media: [{ type: "image", url: PHOTO_B }] },
  ];

  /** Réponse de la route `/api/catalogue/preview`. */
  function previewResponse(
    body: Partial<{ items: unknown[]; count: number; mirrors: unknown[] }> = {},
    status = 200,
  ) {
    return new Response(
      JSON.stringify(
        status === 200
          ? { items: publicSales, count: 2276, mirrors: [[PHOTO, mirror]], ...body }
          : { ok: false, error: "Catalogue indisponible." },
      ),
      { status, headers: { "content-type": "application/json" } },
    );
  }
  const fetchMock = vi.fn();
  const requestedUrls = () => fetchMock.mock.calls.map(([url]) => String(url));

  beforeEach(() => {
    getSales.mockReset();
    getSalesForSearch.mockReset();
    getSaleMapPoints.mockReset();
    rpc.mockReset();
    fetchMock.mockReset().mockImplementation(() => Promise.resolve(previewResponse()));
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    forgetRememberedPhotoMirrors();
  });

  describe("visiteur anonyme : un seul aller-retour sur notre domaine", () => {
    beforeEach(() => {
      vi.stubEnv("NEXT_PUBLIC_PHOTO_MIRROR", "on");
    });

    it("demande la page à /api/catalogue/preview et jamais à Supabase", async () => {
      const items = await fetchSearchResults({ search: { department: "33" }, preview: true });

      expect(requestedUrls()).toEqual(["/api/catalogue/preview?department=33"]);
      expect(rpc).not.toHaveBeenCalled();
      expect(items.map((sale) => sale.id)).toEqual(["a", "b"]);
    });

    it("pose les copies de photos de la réponse, sans second appel", async () => {
      const [first, second] = await fetchSearchResults({ search: {}, preview: true });

      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(rpc).not.toHaveBeenCalled();
      expect(first!.media![0]).toMatchObject({ url: PHOTO, mirror: { path640: mirror.path640 } });
      expect(second!.media![0]).toEqual({ type: "image", url: PHOTO_B });
    });

    it("garde la carte au même format pour la carte Mapbox (coordonnées publiques)", async () => {
      const [sale] = await fetchSearchResults({ search: {}, preview: true });
      const { buildMapboxSaleFeatureCollection } = await import("@/lib/mapbox-sales");

      expect(buildMapboxSaleFeatureCollection([sale!]).features[0]!.geometry.coordinates).toEqual([
        -0.58, 44.84,
      ]);
    });

    it("partage un seul appel entre la liste et le total d'une même recherche", async () => {
      const search = { query: "Nouvelle-Aquitaine", page: 2 };
      const [items, count] = await Promise.all([
        fetchSearchResults({ search, preview: true }),
        fetchSearchCount({ search, preview: true }),
      ]);

      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(items).toHaveLength(2);
      expect(count).toBe(2276);
    });

    it("sépare les recherches différentes et refait l'appel quand la précédente est terminée", async () => {
      await Promise.all([
        fetchSearchResults({ search: { saleType: "notary", page: 2 }, preview: true }),
        fetchSearchResults({ search: { saleType: "tribunal", page: 2 }, preview: true }),
      ]);
      expect(requestedUrls().sort()).toEqual([
        "/api/catalogue/preview?page=2&saleType=notary",
        "/api/catalogue/preview?page=2&saleType=tribunal",
      ]);

      await fetchSearchResults({ search: { saleType: "notary", page: 2 }, preview: true });
      expect(fetchMock).toHaveBeenCalledTimes(3);
    });

    it("n'envoie que les critères publics, dans un ordre stable", async () => {
      await fetchSearchResults({
        search: {
          sort: "price_asc",
          city: "Bordeaux",
          minSqft: 80,
          minBeds: 3,
          minSaleDate: "2026-09-11",
          maxSaleDate: "2026-10-01",
          page: 4,
          limit: 50,
          occupancy: "vacant",
          minScore: 70,
          dpeClasses: ["A"],
          viewport: { north: 45, south: 44, east: 1, west: 0 },
        },
        preview: true,
      });

      const url = new URL(requestedUrls()[0]!, "https://example.test");
      expect(url.pathname).toBe("/api/catalogue/preview");
      expect([...url.searchParams.keys()]).toEqual([
        "city",
        "limit",
        "maxSaleDate",
        "minBeds",
        "minSaleDate",
        "minSqft",
        "page",
        "sort",
      ]);
    });

    it("compte : lit le total de la même réponse", async () => {
      await expect(fetchSearchCount({ search: {}, preview: true })).resolves.toBe(2276);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it("un rafraîchissement sans copie ne retire pas la copie déjà connue", async () => {
      vi.stubGlobal("window", {});
      await fetchSearchResults({ search: {}, preview: true });

      fetchMock.mockImplementation(() => Promise.resolve(previewResponse({ mirrors: [] })));
      const refreshed = await fetchSearchResults({ search: {}, preview: true });

      expect(refreshed[0]!.media![0]).toMatchObject({
        url: PHOTO,
        mirror: { path640: mirror.path640 },
      });
      expect(refreshed[1]!.media![0]).toEqual({ type: "image", url: PHOTO_B });
    });

    it("réponse sans copie : les photos des sources, comme avant", async () => {
      fetchMock.mockImplementation(() => Promise.resolve(previewResponse({ mirrors: [] })));

      const items = await fetchSearchResults({ search: {}, preview: true });

      expect(JSON.stringify(items)).not.toContain("mirror");
    });

    it("n'affiche aucun champ réservé même si la réponse en contenait", async () => {
      const items = await fetchSearchResults({ search: {}, preview: true });

      for (const key of ["address", "lawyer_contact", "documents", "investment_score"]) {
        expect(items[0]).not.toHaveProperty(key);
      }
    });

    it.each([400, 429, 503])(
      "une réponse %i lève une erreur (affichée par la page, comme avant)",
      async (status) => {
        fetchMock.mockImplementation(() => Promise.resolve(previewResponse({}, status)));

        await expect(fetchSearchResults({ search: {}, preview: true })).rejects.toMatchObject({
          status,
        });
        // L'échec ne reste pas en mémoire : la tentative suivante refait l'appel.
        fetchMock.mockImplementation(() => Promise.resolve(previewResponse()));
        await expect(fetchSearchResults({ search: {}, preview: true })).resolves.toHaveLength(2);
      },
    );

    it("une page hors bornes (400) n'est pas une panne : erreur dédiée, jamais rejouée par la page", async () => {
      fetchMock.mockImplementation(() =>
        Promise.resolve(
          new Response(JSON.stringify({ ok: false, error: "Page hors limites." }), {
            status: 400,
            headers: { "content-type": "application/json" },
          }),
        ),
      );

      const failure = await fetchSearchResults({ search: { page: 999 }, preview: true }).catch(
        (error: unknown) => error,
      );
      expect(failure).toBeInstanceOf(SearchRejectedError);
      expect(isOutOfRangeSearchError(failure)).toBe(true);
      expect((failure as Error).message).toBe(OUT_OF_RANGE_MESSAGE);
      // La règle de relance de la page ne rejoue pas cette erreur.
      expect(retryUnlessRefused(0, failure)).toBe(false);
      // Le service ne relance rien de lui-même.
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it("un autre refus de la route (400) garde son message, sans proposer la page 1", async () => {
      fetchMock.mockImplementation(() =>
        Promise.resolve(
          new Response(JSON.stringify({ ok: false, error: "Zone trop large." }), { status: 400 }),
        ),
      );

      const failure = await fetchSearchCount({ search: {}, preview: true }).catch(
        (error: unknown) => error,
      );
      expect(failure).toBeInstanceOf(SearchRejectedError);
      expect(isOutOfRangeSearchError(failure)).toBe(false);
      expect((failure as Error).message).toBe("Zone trop large.");
    });

    it("une panne (503) reste une panne : retentée une fois", async () => {
      fetchMock.mockImplementation(() => Promise.resolve(previewResponse({}, 503)));
      const failure = await fetchSearchResults({ search: {}, preview: true }).catch(
        (error: unknown) => error,
      );
      expect(failure).not.toBeInstanceOf(SearchRejectedError);
      expect(retryUnlessRefused(0, failure)).toBe(true);
    });

    it.each([
      ["une page HTML (proxy, CDN)", () => new Response("<html>502</html>", { status: 200 })],
      ["un corps vide", () => new Response("", { status: 200 })],
      ["un JSON null", () => new Response("null", { status: 200 })],
      ["des ventes absentes", () => new Response(JSON.stringify({ count: 3 }), { status: 200 })],
      [
        "des ventes qui ne sont pas une liste",
        () => new Response(JSON.stringify({ items: {}, count: 3 }), { status: 200 }),
      ],
      [
        "un total absent",
        () => new Response(JSON.stringify({ items: publicSales }), { status: 200 }),
      ],
      [
        "un total en texte",
        () => new Response(JSON.stringify({ items: publicSales, count: "2276" }), { status: 200 }),
      ],
    ])("une réponse 200 avec %s lève une erreur lisible", async (_label, response) => {
      fetchMock.mockImplementation(() => Promise.resolve(response()));

      for (const call of [
        () => fetchSearchResults({ search: {}, preview: true }),
        () => fetchSearchCount({ search: {}, preview: true }),
      ]) {
        const failure = await call().catch((error: unknown) => error);

        expect(failure).toBeInstanceOf(Error);
        expect((failure as Error).message).toBe(
          "Le catalogue a renvoyé une réponse illisible. Réessayez dans un instant.",
        );
      }
    });

    it("des copies illisibles valent « aucune copie » et ne bloquent pas la liste", async () => {
      fetchMock.mockImplementation(() =>
        Promise.resolve(
          new Response(JSON.stringify({ items: publicSales, count: 2, mirrors: "oups" }), {
            status: 200,
          }),
        ),
      );

      const items = await fetchSearchResults({ search: {}, preview: true });

      expect(items).toHaveLength(2);
      expect(items[0]!.media![0]).toEqual({ type: "image", url: PHOTO });
    });
  });

  describe("recherche connectée : copies des photos", () => {
    const mirrorRow = {
      source_url: PHOTO,
      path_640: "s/abc-640.webp",
      path_1600: "s/abc-1600.webp",
      width: 1600,
      height: 1200,
    };
    const mirrorCalls = () => rpc.mock.calls.filter(([name]) => name === "sale_photo_mirrors");

    beforeEach(() => {
      vi.stubEnv("NEXT_PUBLIC_PHOTO_MIRROR", "on");
      vi.spyOn(console, "warn").mockImplementation(() => undefined);
    });

    it("cherche la photo que la carte affichera, pas media[0]", async () => {
      rpc.mockResolvedValue({ data: [mirrorRow], error: null });
      getSalesForSearch.mockResolvedValue([
        {
          id: "full",
          media: [
            { type: "image", url: "https://www.licitor.com/images/logo.png" },
            { type: "image", url: PHOTO },
          ],
        },
      ]);

      const [sale] = await fetchSearchResults({ search: {}, preview: false });

      expect(mirrorCalls()[0]![1]).toEqual({ p_source_urls: [PHOTO] });
      expect(sale!.media![1]!.mirror?.path640).toBe("s/abc-640.webp");
      expect(sale!.media![0]).not.toHaveProperty("mirror");
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it("la 1re photo de chaque vente reçoit sa copie, en un seul appel", async () => {
      rpc.mockResolvedValue({ data: [mirrorRow], error: null });
      getSalesForSearch.mockResolvedValue([
        {
          id: "full",
          media: [
            { type: "image", url: PHOTO },
            { type: "image", url: PHOTO_B },
          ],
        },
      ]);

      const [sale] = await fetchSearchResults({ search: {}, preview: false });

      expect(mirrorCalls()).toHaveLength(1);
      expect(mirrorCalls()[0]![1]).toEqual({ p_source_urls: [PHOTO] });
      expect(sale!.media![0]!.mirror?.path1600).toBe("s/abc-1600.webp");
      expect(sale!.media![1]).toEqual({ type: "image", url: PHOTO_B });
    });

    it("withMirrors: false rend les ventes sans attendre ni appeler les copies", async () => {
      getSalesForSearch.mockResolvedValue([{ id: "full", media: [{ type: "image", url: PHOTO }] }]);

      const items = await fetchSearchResults({ search: {}, preview: false, withMirrors: false });

      expect(items.map((sale) => sale.id)).toEqual(["full"]);
      expect(rpc).not.toHaveBeenCalled();
    });

    it("fetchSearchPhotoMirrors : un seul appel pour la page, URL d'origine vers copie", async () => {
      rpc.mockResolvedValue({ data: [mirrorRow], error: null });
      const sales = [
        { id: "a", media: [{ type: "image", url: PHOTO }] },
        { id: "b", media: [{ type: "image", url: PHOTO_B }] },
      ] as never[];

      const mirrors = await fetchSearchPhotoMirrors(sales);

      expect(mirrorCalls()).toHaveLength(1);
      expect(mirrorCalls()[0]![1]).toEqual({ p_source_urls: [PHOTO, PHOTO_B] });
      expect([...mirrors.keys()]).toEqual([PHOTO]);
      expect(mirrors.get(PHOTO)?.path640).toBe("s/abc-640.webp");
    });

    it("fetchSearchPhotoMirrors : table vide en cas de panne, d'interrupteur éteint ou de page vide", async () => {
      rpc.mockResolvedValue({ data: null, error: { message: "boom" } });
      const sales = [{ id: "a", media: [{ type: "image", url: PHOTO }] }] as never[];
      expect((await fetchSearchPhotoMirrors(sales)).size).toBe(0);

      expect((await fetchSearchPhotoMirrors([])).size).toBe(0);

      rpc.mockClear();
      vi.stubEnv("NEXT_PUBLIC_PHOTO_MIRROR", "off");
      expect((await fetchSearchPhotoMirrors(sales)).size).toBe(0);
      expect(rpc).not.toHaveBeenCalled();
    });

    it("interrupteur éteint : aucune fonction appelée, résultats identiques", async () => {
      vi.stubEnv("NEXT_PUBLIC_PHOTO_MIRROR", "off");
      getSalesForSearch.mockResolvedValue([{ id: "full", media: [{ type: "image", url: PHOTO }] }]);

      const items = await fetchSearchResults({ search: {}, preview: false });

      expect(rpc).not.toHaveBeenCalled();
      expect(JSON.stringify(items)).not.toContain("mirror");
    });

    it("fonction en erreur : la recherche reste intacte", async () => {
      rpc.mockResolvedValue({ data: null, error: { message: "boom" } });
      getSalesForSearch.mockResolvedValue([{ id: "full", media: [{ type: "image", url: PHOTO }] }]);

      const items = await fetchSearchResults({ search: {}, preview: false });

      expect(items.map((sale) => sale.id)).toEqual(["full"]);
      expect(JSON.stringify(items)).not.toContain("mirror");
    });
  });

  it("fetches only the requested authenticated page with a real offset", async () => {
    getSalesForSearch.mockResolvedValue([]);

    await fetchSearchResults({
      search: { page: 3, limit: 24, sort: "newest" },
      preview: false,
      discovery: true,
    });

    expect(getSalesForSearch).toHaveBeenCalledWith(expect.any(Object), 24, "date_desc", 48, {
      discovery: true,
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("excludes homepage example sales from authenticated and map results", async () => {
    const example = {
      id: "example-immojudis-nantes-maison",
      source_name: "Dossier de démonstration Immojudis",
    };
    const realSale = { id: "49deebe5-bbba-4c8a-9f4e-237a2edbae94" };
    getSalesForSearch.mockResolvedValue([example, realSale]);
    getSaleMapPoints.mockResolvedValue([realSale, example]);

    await expect(fetchSearchResults({ search: {}, preview: false })).resolves.toEqual([realSale]);
    await expect(fetchSearchMapResults({})).resolves.toEqual([realSale]);
  });
});

describe("advanced filters before pagination", () => {
  it("finds matches beyond the first 100 candidates and shares the scan with the counter", async () => {
    getSales.mockReset();
    const sale = {
      id: "match",
      property_type: "house",
      starting_price_eur: 50000,
      app_surface_m2: 100,
      app_surface_kind: "habitable",
    };
    getSales
      .mockResolvedValueOnce(
        Array.from({ length: 100 }, (_, i) => ({
          ...sale,
          id: String(i),
          starting_price_eur: 500000,
        })),
      )
      .mockResolvedValueOnce([sale]);
    const search = { maxPricePerM2: 1000 };
    const [rows, count] = await Promise.all([
      fetchSearchResults({ search, preview: false }),
      fetchSearchCount({ search, preview: false }),
    ]);
    expect(rows.map((row) => row.id)).toEqual(["match"]);
    expect(count).toBe(1);
    expect(getSales).toHaveBeenCalledTimes(2);
    expect(getSales.mock.calls[1][3]).toBe(100);
  });
});

describe("complete scan for advanced filters", () => {
  // A catalogue of `size` sales; `getSales` answers like the database: `limit` rows from `offset`.
  function catalogue(size: number) {
    const rows = Array.from({ length: size }, (_, index) => ({
      id: `sale-${index}`,
      starting_price_eur: 1000 + index,
      app_surface_m2: 50,
    }));
    let inFlight = 0;
    let peak = 0;
    const offsets: number[] = [];
    getSales.mockImplementation(async (_filters, limit: number, _sort, offset: number) => {
      offsets.push(offset);
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 2));
      inFlight -= 1;
      return rows.slice(offset, offset + limit);
    });
    return { rows, offsets, peak: () => peak };
  }
  const search = { maxPricePerM2: 1_000_000 };

  beforeEach(() => {
    getSales.mockReset();
    getSalesCount.mockReset();
  });

  it.each([0, 1, 99, 100, 101, 1753, 4000, 9999])(
    "returns the %i sales in database order, whatever the count says",
    async (size) => {
      for (const count of [size, Math.max(0, size - 500), size + 900, new Error("down")]) {
        const { rows, peak } = catalogue(size);
        if (count instanceof Error) getSalesCount.mockRejectedValue(count);
        else getSalesCount.mockResolvedValue(count);

        const found = await fetchSearchResults({
          search: { ...search, limit: 100_000 },
          preview: false,
          discovery: size % 2 === 0,
        });

        expect(
          found.map((sale) => sale.id),
          `${size} / ${String(count)}`,
        ).toEqual(rows.map((row) => row.id));
        expect(peak()).toBeLessThanOrEqual(4);
        getSales.mockReset();
      }
    },
  );

  it("counts with the filters and the view of the batches, and shares the scan with the count", async () => {
    const { offsets } = catalogue(350);
    getSalesCount.mockResolvedValue(350);

    const [results, count] = await Promise.all([
      fetchSearchResults({ search: { ...search, limit: 1000 }, preview: false }),
      fetchSearchCount({ search, preview: false }),
    ]);

    expect(results).toHaveLength(350);
    expect(count).toBe(350);
    // Four batches, once: the list and the count share one scan.
    expect([...offsets].sort((a, b) => a - b)).toEqual([0, 100, 200, 300]);
    expect(getSalesCount).toHaveBeenCalledTimes(1);
    expect(getSalesCount).toHaveBeenCalledWith(expect.anything(), { discovery: false });
    expect(getSales).toHaveBeenCalledWith(expect.anything(), 100, expect.anything(), 300, {
      discovery: false,
    });
  });

  it("dessine le même tracé avec et sans filtre avancé, même si la vue du balayage n'a pas la précision", async () => {
    // Les vues de recherche (`v_auction_sales_app_search`, `…_discovery_search`) n'ont pas
    // `location_precision` : la carte la relit avec les points des mêmes critères.
    expect(SEARCH_SCAN_COLUMNS.split(",")).not.toContain("location_precision");
    const scanned = { id: "sale-scan", starting_price_eur: 1000, app_surface_m2: 50 };
    getSales.mockImplementation(async (_filters, limit: number, _sort, offset: number) =>
      offset === 0 ? [{ ...scanned, latitude: 44.84, longitude: -0.58 }].slice(0, limit) : [],
    );
    getSalesCount.mockResolvedValue(1);
    const approx = async (criteria: SalesSearchParams, location_precision: string | null) => {
      getSaleMapPoints.mockReset().mockResolvedValue([
        { ...scanned, latitude: 44.84, longitude: -0.58, location_precision, quality_flags: [] },
        // Un point que les critères avancés écartent ne revient pas sur la carte.
        ...(criteria === search ? [{ id: "ecartee", location_precision }] : []),
      ]);
      const points = await fetchSearchMapResults(criteria);
      expect(points.map((sale) => sale.id)).toEqual(["sale-scan"]);
      expect(getSaleMapPoints).toHaveBeenCalledTimes(1);
      return buildMapboxSaleFeatureCollection(points).features[0]!.properties.approx;
    };

    for (const precision of [null, "unknown", "municipality", "address"]) {
      const expected = precision === "address" ? 0 : 1;
      expect(await approx(search, precision), `avancé, ${precision}`).toBe(expected);
      expect(await approx({ department: "33" }, precision), `simple, ${precision}`).toBe(expected);
    }
  });

  it("garde les points, en pointillé, quand la lecture de leur précision échoue", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const scanned = { id: "sale-scan", starting_price_eur: 1000, app_surface_m2: 50 };
    getSales.mockImplementation(async (_filters, limit: number, _sort, offset: number) =>
      offset === 0 ? [{ ...scanned, latitude: 44.84, longitude: -0.58 }].slice(0, limit) : [],
    );
    getSalesCount.mockResolvedValue(1);
    getSaleMapPoints.mockReset().mockRejectedValue({ code: "57014", message: "détail interne" });

    const points = await fetchSearchMapResults(search);

    expect(points.map((sale) => sale.id)).toEqual(["sale-scan"]);
    expect(buildMapboxSaleFeatureCollection(points).features[0]!.properties.approx).toBe(1);
    expect(String(warn.mock.calls[0])).not.toContain("détail interne");
    warn.mockRestore();
  });

  it("ne relit aucun point quand les filtres avancés n'en laissent aucun", async () => {
    getSales.mockResolvedValue([]);
    getSalesCount.mockResolvedValue(0);
    getSaleMapPoints.mockReset();

    expect(await fetchSearchMapResults(search)).toEqual([]);
    expect(getSaleMapPoints).not.toHaveBeenCalled();
  });

  it("still refuses a search of 10 000 sales or more", async () => {
    catalogue(10_000);
    getSalesCount.mockResolvedValue(10_000);

    await expect(fetchSearchResults({ search, preview: false })).rejects.toThrow(
      "Cette recherche est trop large",
    );
  });

  it("passes on the failure of a batch", async () => {
    catalogue(1000);
    getSalesCount.mockResolvedValue(1000);
    getSales.mockImplementation(async (_f, _l, _s, offset: number) => {
      if (offset === 500) throw new Error("lecture impossible");
      return Array.from({ length: 100 }, (_, index) => ({ id: `${offset}-${index}` }));
    });

    await expect(fetchSearchResults({ search, preview: false })).rejects.toThrow(
      "lecture impossible",
    );
  });
});

describe("balayage : colonnes légères, colonnes lourdes relues pour peu de ventes", () => {
  const row = (id: string, extra: Record<string, unknown> = {}) => ({
    id,
    property_type: "apartment",
    starting_price_eur: 50_000,
    app_surface_m2: 100,
    app_surface_kind: "habitable",
    ...extra,
  });

  beforeEach(() => {
    getSales.mockReset();
    getSalesCount.mockReset();
  });

  it("relit les colonnes de la carte de résultat pour la seule page affichée", async () => {
    const rows = Array.from({ length: 60 }, (_, index) => row(`sale-${index}`));
    getSales.mockImplementation(async (_f, limit: number, _s, offset: number) =>
      rows.slice(offset, offset + limit),
    );
    getSalesCount.mockResolvedValue(60);
    getSaleRowsByIds.mockImplementation(async (ids: string[]) =>
      ids.map((id) => ({ id, media: [{ type: "image", url: `https://x.test/${id}.jpg` }] })),
    );

    const page = await fetchSearchResults({
      search: { maxPricePerM2: 1000, page: 2, limit: 24 },
      preview: false,
    });

    expect(page.map((sale) => sale.id)).toEqual(rows.slice(24, 48).map((sale) => sale.id));
    expect(page[0]).toMatchObject({ starting_price_eur: 50_000, media: [{ type: "image" }] });
    expect(getSaleRowsByIds).toHaveBeenCalledTimes(1);
    expect(getSaleRowsByIds).toHaveBeenCalledWith(
      rows.slice(24, 48).map((sale) => sale.id),
      "card",
      { discovery: false },
    );
  });

  it("garde la procédure complète du balayage, pas le seul calendrier de la carte", async () => {
    const sale_window = { opens_at: "2026-12-21T13:00:00Z", closes_at: "2026-12-27T17:00:00Z" };
    const sale_procedure = { sale_window, organizer_name: "Étude fictive" };
    getSales.mockResolvedValue([row("sale-1", { sale_procedure })]);
    getSalesCount.mockResolvedValue(1);
    getSaleRowsByIds.mockResolvedValue([
      { id: "sale-1", media: [], sale_procedure: { sale_window, sale_session: null } },
    ]);
    const [sale] = await fetchSearchResults({ search: { maxPricePerM2: 1000 }, preview: false });
    expect(sale).toMatchObject({ media: [] });
    expect(sale.sale_procedure).toEqual(sale_procedure);
  });

  it("DPE : les blocs des sources ne sont relus que pour les ventes retenues par les autres critères", async () => {
    getSales.mockResolvedValue([
      row("cher", { starting_price_eur: 900_000 }),
      row("dpe-a"),
      row("dpe-g"),
    ]);
    getSalesCount.mockResolvedValue(3);
    getSaleRowsByIds.mockImplementation(async (ids: string[], columns: string) =>
      columns === "detail"
        ? ids.map((id) => ({ id, source_blocks: { dpe: id === "dpe-a" ? "A" : "G" } }))
        : [],
    );

    const found = await fetchSearchResults({
      search: { maxPricePerM2: 1000, dpeClasses: ["A"] },
      preview: false,
    });

    expect(found.map((sale) => sale.id)).toEqual(["dpe-a"]);
    expect(getSaleRowsByIds).toHaveBeenCalledWith(["dpe-a", "dpe-g"], "detail", {
      discovery: false,
    });
  });

  it.each([{ minYield: 1 }, { saleType: "notary" as const, maxPricePerM2: 1000 }])(
    "rendement ou type de vente : relit les blocs des sources (régime de frais, procédure) %o",
    async (search) => {
      getSales.mockResolvedValue([row("a")]);
      getSalesCount.mockResolvedValue(1);
      await fetchSearchCount({ search, preview: false });
      expect(getSaleRowsByIds).toHaveBeenCalledWith(["a"], "detail", { discovery: false });
    },
  );

  it("« rendement minimal » écarte un bien occupé, pas un bien loué", async () => {
    const home = { department: "33", property_type: "apartment", app_surface_m2: 50 };
    getSales.mockResolvedValue([
      row("loue", { ...home, occupancy_status: "rented" }),
      row("occupe", { ...home, occupancy_status: "occupied" }),
    ]);
    getSalesCount.mockResolvedValue(2);

    const rows = await fetchSearchResults({ search: { minYield: 1 }, preview: false });

    expect(rows.map((sale) => sale.id)).toEqual(["loue"]);
  });

  it("sans critère de DPE, de visite ni de texte, aucune colonne lourde n'est relue", async () => {
    getSales.mockResolvedValue([row("a"), row("b", { starting_price_eur: 900_000 })]);
    getSalesCount.mockResolvedValue(2);

    const count = await fetchSearchCount({ search: { maxPricePerM2: 1000 }, preview: false });

    expect(count).toBe(1);
    expect(getSaleRowsByIds).not.toHaveBeenCalled();
  });
});

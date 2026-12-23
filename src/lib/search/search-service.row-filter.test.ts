import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AuctionSale } from "@/lib/types";

const queries = vi.hoisted(() => ({
  getSalesForCompleteSearch: vi.fn(),
  getSaleRowsByIds: vi.fn(),
  getSalesCount: vi.fn(),
  getSalesForSearch: vi.fn(),
  getSaleMapPoints: vi.fn(),
}));
vi.mock("@/lib/queries", () => queries);

import {
  fetchSearchCount,
  fetchSearchHiddenCount,
  fetchSearchMapResults,
  fetchSearchResults,
  type SearchRowFilter,
} from "./search-service";

/** `size` ventes ; la lecture complète répond comme la base : `limit` lignes depuis `offset`. */
function catalogue(size: number) {
  const rows = Array.from({ length: size }, (_, index) => ({
    id: `sale-${index}`,
    starting_price_eur: 1000 + index,
    app_surface_m2: 50,
    latitude: 44.8,
    longitude: -0.5,
  }));
  queries.getSalesForCompleteSearch.mockImplementation(
    async (_filters, limit: number, _sort, offset: number) => rows.slice(offset, offset + limit),
  );
  queries.getSalesCount.mockResolvedValue(size);
  return rows;
}

/** Garde les ventes au numéro pair. */
const evenOnly: SearchRowFilter = {
  key: "pairs",
  keep: (rows) => rows.filter((row) => Number(row.id.split("-")[1]) % 2 === 0),
};

const ids = (sales: AuctionSale[]) => sales.map((sale) => sale.id);

/** Chaque test commence plus d'une minute après le précédent : aucune lecture gardée ne le suit. */
let clock = Date.parse("2026-12-17T10:00:00Z");
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  clock += 10 * 60_000;
  vi.setSystemTime(clock);
  for (const mock of Object.values(queries)) mock.mockReset();
  queries.getSaleRowsByIds.mockResolvedValue([]);
  queries.getSaleMapPoints.mockResolvedValue([]);
});
afterEach(() => {
  vi.useRealTimers();
});

const risksReads = () =>
  queries.getSaleRowsByIds.mock.calls.filter(([, columns]) => columns === "risks").length;

describe("lecture filtrée gardée une minute", () => {
  it("deux pages successives : une seule lecture (total, pages et risques), seules les cartes de la page sont relues", async () => {
    catalogue(250);
    const search = { department: "33", limit: 10 };

    const first = await fetchSearchResults({ search, preview: false, rowFilter: evenOnly });
    vi.setSystemTime(clock + 59_000);
    const second = await fetchSearchResults({
      search: { ...search, page: 2 },
      preview: false,
      rowFilter: evenOnly,
    });
    await fetchSearchHiddenCount({ search: { ...search, page: 2 }, rowFilter: evenOnly });

    expect(ids(first)[0]).toBe("sale-0");
    expect(ids(second)[0]).toBe("sale-20");
    expect(queries.getSalesCount).toHaveBeenCalledTimes(1);
    expect(queries.getSalesForCompleteSearch).toHaveBeenCalledTimes(3);
    expect(risksReads()).toBe(1);
    expect(queries.getSaleRowsByIds.mock.calls.filter(([, columns]) => columns === "card")).toEqual(
      [expect.anything(), expect.anything()],
    );
  });

  it("autres critères ou autre tri : nouvelle lecture", async () => {
    catalogue(30);
    await fetchSearchResults({ search: { department: "33" }, preview: false, rowFilter: evenOnly });
    await fetchSearchResults({ search: { department: "40" }, preview: false, rowFilter: evenOnly });
    await fetchSearchResults({
      search: { department: "40", sort: "price_asc" },
      preview: false,
      rowFilter: evenOnly,
    });

    expect(queries.getSalesForCompleteSearch).toHaveBeenCalledTimes(3);
    expect(risksReads()).toBe(3);
  });

  it("au plus deux recherches gardées : une troisième fait oublier la plus ancienne", async () => {
    catalogue(30);
    for (const department of ["33", "40", "64", "40", "33"]) {
      await fetchSearchResults({ search: { department }, preview: false, rowFilter: evenOnly });
    }

    // 33, 40, 64 lues ; 40 encore gardée ; 33 oubliée à l'arrivée de 64, donc relue.
    expect(queries.getSalesForCompleteSearch).toHaveBeenCalledTimes(4);
  });

  it("une minute après son départ, la lecture est refaite (relecture automatique comprise)", async () => {
    catalogue(30);
    const search = { department: "33" };
    await fetchSearchResults({ search, preview: false, rowFilter: evenOnly });
    vi.setSystemTime(clock + 60_000);
    await fetchSearchResults({ search, preview: false, rowFilter: evenOnly });

    expect(queries.getSalesCount).toHaveBeenCalledTimes(2);
    expect(queries.getSalesForCompleteSearch).toHaveBeenCalledTimes(2);
    expect(risksReads()).toBe(2);
  });

  it("une lecture encore en cours après une minute est partagée, pas relancée", async () => {
    catalogue(30);
    const riskReads: Array<(rows: AuctionSale[]) => void> = [];
    queries.getSaleRowsByIds.mockImplementation((_ids, columns) =>
      columns === "risks" ? new Promise((resolve) => riskReads.push(resolve)) : [],
    );
    const search = { department: "33", limit: 10 };
    const first = fetchSearchResults({ search, preview: false, rowFilter: evenOnly });
    await vi.waitFor(() => expect(risksReads()).toBe(1));
    vi.setSystemTime(clock + 61_000);
    const second = fetchSearchResults({
      search: { ...search, page: 2 },
      preview: false,
      rowFilter: evenOnly,
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    for (const finish of riskReads) finish([]);

    expect(ids(await first)[0]).toBe("sale-0");
    expect(ids(await second)[0]).toBe("sale-20");
    expect(queries.getSalesForCompleteSearch).toHaveBeenCalledTimes(1);
    expect(risksReads()).toBe(1);
  });

  it("une lecture en échec n'est pas gardée : le nouvel essai relit", async () => {
    catalogue(30);
    queries.getSaleRowsByIds.mockRejectedValueOnce(new Error("Base indisponible"));
    const search = { department: "33" };

    await expect(
      fetchSearchResults({ search, preview: false, rowFilter: evenOnly }),
    ).rejects.toThrow("Base indisponible");
    expect(
      ids(await fetchSearchResults({ search, preview: false, rowFilter: evenOnly })),
    ).toHaveLength(15);
    expect(risksReads()).toBe(2);
  });

  it("sans filtre de lignes, rien n'est gardé une fois la lecture finie", async () => {
    catalogue(30);
    const search = { maxPricePerM2: 1_000_000 };
    await fetchSearchResults({ search, preview: false });
    await fetchSearchResults({ search: { ...search, page: 2 }, preview: false });

    expect(queries.getSalesForCompleteSearch).toHaveBeenCalledTimes(2);
  });
});

describe("filtre de lignes posé par la page", () => {
  it("passe une recherche de la base à la lecture complète, filtrée avant le découpage en pages", async () => {
    catalogue(60);
    const search = { department: "33", page: 2, limit: 10 };

    const [page, count, map, hidden] = await Promise.all([
      fetchSearchResults({ search, preview: false, rowFilter: evenOnly }),
      fetchSearchCount({ search, preview: false, rowFilter: evenOnly }),
      fetchSearchMapResults(search, { rowFilter: evenOnly }),
      fetchSearchHiddenCount({ search, rowFilter: evenOnly }),
    ]);

    // Page 2 des ventes gardées (paires) : la 11e à la 20e, pas les ventes 10 à 19 filtrées après coup.
    expect(ids(page)).toEqual(Array.from({ length: 10 }, (_, i) => `sale-${20 + 2 * i}`));
    expect(count).toBe(30);
    expect(map).toHaveLength(30);
    expect(hidden).toBe(30);
    expect(queries.getSalesForSearch).not.toHaveBeenCalled();
    // Liste, total, carte et compteur partagent une seule lecture complète (pages de 100), et le total
    // lu pour choisir la lecture complète n'est pas relu par elle.
    expect(queries.getSalesForCompleteSearch).toHaveBeenCalledTimes(1);
    expect(queries.getSalesCount).toHaveBeenCalledTimes(1);
  });

  it("sans filtre de lignes, la même recherche reste servie par la base", async () => {
    queries.getSalesForSearch.mockResolvedValue([]);
    queries.getSalesCount.mockResolvedValue(60);

    await fetchSearchResults({ search: { department: "33" }, preview: false });
    await fetchSearchCount({ search: { department: "33" }, preview: false });

    expect(queries.getSalesForSearch).toHaveBeenCalledOnce();
    expect(queries.getSalesForCompleteSearch).not.toHaveBeenCalled();
  });

  it("s'applique aussi après les filtres lus sur les lignes", async () => {
    catalogue(10);
    const search = { maxPricePerM2: 1_000_000 };

    expect(ids(await fetchSearchResults({ search, preview: false, rowFilter: evenOnly }))).toEqual([
      "sale-0",
      "sale-2",
      "sale-4",
      "sale-6",
      "sale-8",
    ]);
    expect(await fetchSearchHiddenCount({ search, rowFilter: evenOnly })).toBe(5);
  });

  it("recherche au-delà du garde-fou : servie par la base sans le filtre, compteur `null`", async () => {
    queries.getSalesCount.mockResolvedValue(10_000);
    queries.getSalesForSearch.mockResolvedValue([{ id: "sale-1" }, { id: "sale-2" }]);
    const keep = vi.fn(evenOnly.keep);
    const rowFilter = { ...evenOnly, keep };

    const [page, count, hidden] = await Promise.all([
      fetchSearchResults({ search: {}, preview: false, rowFilter }),
      fetchSearchCount({ search: {}, preview: false, rowFilter }),
      fetchSearchHiddenCount({ search: {}, rowFilter }),
    ]);

    expect(ids(page)).toEqual(["sale-1", "sale-2"]);
    expect(count).toBe(10_000);
    expect(hidden).toBeNull();
    expect(keep).not.toHaveBeenCalled();
    expect(queries.getSalesForCompleteSearch).not.toHaveBeenCalled();
  });

  it("aucune pépite : rien à lire ni à masquer", async () => {
    vi.resetModules();
    vi.doMock("./pepite-filter", () => ({ fetchPepiteSaleIds: async () => new Set() }));
    const service = await import("./search-service");

    expect(
      await service.fetchSearchHiddenCount({ search: { pepite: true }, rowFilter: evenOnly }),
    ).toBe(0);
    expect(queries.getSalesCount).not.toHaveBeenCalled();
    vi.doUnmock("./pepite-filter");
  });

  it("deux filtres différents ne partagent pas leur lecture", async () => {
    catalogue(4);
    const oddOnly: SearchRowFilter = {
      key: "impairs",
      keep: (rows) => rows.filter((row) => Number(row.id.split("-")[1]) % 2 === 1),
    };

    const [even, odd] = await Promise.all([
      fetchSearchResults({ search: {}, preview: false, rowFilter: evenOnly }),
      fetchSearchResults({ search: {}, preview: false, rowFilter: oddOnly }),
    ]);

    expect(ids(even)).toEqual(["sale-0", "sale-2"]);
    expect(ids(odd)).toEqual(["sale-1", "sale-3"]);
  });

  it("relit les risques par lots, au catalogue de l'offre, pour tout filtre actif, et pour lui seul", async () => {
    catalogue(3);
    queries.getSaleRowsByIds.mockResolvedValue([
      { id: "sale-0", risks: [{ risk_label: "servitude", severity: 2 }] },
      { id: "sale-2", risks: [] },
    ]);
    const keep = vi.fn((rows: AuctionSale[]) => rows);

    // Recherche lue en entier, sans filtre de lignes : pas de risques.
    await fetchSearchResults({ search: { maxPricePerM2: 1_000_000 }, preview: false });
    expect(queries.getSaleRowsByIds).not.toHaveBeenCalledWith(
      expect.anything(),
      "risks",
      expect.anything(),
    );

    await fetchSearchHiddenCount({ search: {}, rowFilter: { key: "quelconque", keep } });
    expect(queries.getSaleRowsByIds).toHaveBeenCalledWith(["sale-0", "sale-1", "sale-2"], "risks", {
      discovery: false,
    });
    // Les risques relus sont fusionnés aux lignes jugées, dans leur ordre ; une vente non relue
    // reste sans risques (inconnue pour ces points).
    expect(keep).toHaveBeenLastCalledWith([
      expect.objectContaining({ id: "sale-0", risks: [{ risk_label: "servitude", severity: 2 }] }),
      expect.not.objectContaining({ risks: expect.anything() }),
      expect.objectContaining({ id: "sale-2", risks: [] }),
    ]);
  });
});

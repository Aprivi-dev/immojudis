import { beforeEach, describe, expect, it, vi } from "vitest";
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

beforeEach(() => {
  for (const mock of Object.values(queries)) mock.mockReset();
  queries.getSaleRowsByIds.mockResolvedValue([]);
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

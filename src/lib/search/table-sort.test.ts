import { describe, expect, it } from "vitest";
import { dataSortFromSearch } from "./search-filters";
import type { SearchSortKey } from "./search-url-state";
import {
  nextTableSort,
  nextTableSortAction,
  tableSortDirection,
  type TableSortColumn,
} from "./table-sort";

/** Les tris successifs de la recherche quand on clique `clicks` fois sur l'en-tête. */
function clicks(column: TableSortColumn, from: SearchSortKey, count: number) {
  const sorts: SearchSortKey[] = [];
  let sort = from;
  for (let click = 0; click < count; click += 1) {
    sort = nextTableSort(column, sort);
    sorts.push(sort);
  }
  return sorts;
}

describe("tri de la recherche par les en-têtes du tableau", () => {
  it("prix : croissant au premier clic, puis décroissant, puis en alternance", () => {
    expect(clicks("price", "relevance", 4)).toEqual([
      "price_asc",
      "price_desc",
      "price_asc",
      "price_desc",
    ]);
    expect(nextTableSort("price", "newest")).toBe("price_asc");
  });

  it("date de vente : les plus proches d'abord, puis les plus lointaines, puis en alternance", () => {
    expect(clicks("saleDate", "relevance", 3)).toEqual([
      "sale_date_asc",
      "newest",
      "sale_date_asc",
    ]);
    expect(nextTableSort("saleDate", "price_desc")).toBe("sale_date_asc");
  });

  it("surface : un seul sens, et retour au tri par défaut quand elle trie déjà", () => {
    expect(clicks("surface", "price_asc", 3)).toEqual(["sqft_desc", "relevance", "sqft_desc"]);
  });

  it.each([
    ["price_asc", "price", "ascending"],
    ["price_desc", "price", "descending"],
    ["sale_date_asc", "saleDate", "ascending"],
    ["newest", "saleDate", "descending"],
    ["sqft_desc", "surface", "descending"],
  ] as const)("%s : la colonne %s trie, en sens %s, et elle seule", (sort, column, direction) => {
    for (const other of ["price", "saleDate", "surface"] as const) {
      expect(tableSortDirection(other, sort)).toBe(other === column ? direction : null);
    }
  });

  it("le sens que marque chaque colonne est celui du tri que reçoit la base", () => {
    const applied = (["price", "saleDate", "surface"] as const).flatMap((column) =>
      clicks(column, "relevance", 2).flatMap((sort) => {
        const direction = tableSortDirection(column, sort);
        return direction ? [{ direction, dataSort: dataSortFromSearch(sort) }] : [];
      }),
    );

    expect(applied.map(({ dataSort }) => dataSort)).toEqual([
      "price_asc",
      "price_desc",
      "date_asc",
      "date_desc",
      "surface_desc",
    ]);
    for (const { direction, dataSort } of applied) {
      expect(dataSort.endsWith(direction === "ascending" ? "_asc" : "_desc")).toBe(true);
    }
  });

  it.each(["relevance", "score_desc", "beds_desc", "distance"] as const)(
    "un tri sans colonne (%s) ne marque aucune colonne",
    (sort) => {
      for (const column of ["price", "saleDate", "surface"] as const) {
        expect(tableSortDirection(column, sort)).toBeNull();
      }
    },
  );

  it("dit ce que fera le clic, et nomme le tri par défaut comme le menu « Tri »", () => {
    expect(nextTableSortAction("price", "relevance")).toBe("trier par ordre croissant");
    expect(nextTableSortAction("price", "price_asc")).toBe("trier par ordre décroissant");
    expect(nextTableSortAction("saleDate", "newest")).toBe("trier par ordre croissant");
    expect(nextTableSortAction("surface", "relevance")).toBe("trier par ordre décroissant");
    expect(nextTableSortAction("surface", "sqft_desc")).toBe(
      "revenir au tri « Mieux renseignées d’abord »",
    );
  });
});

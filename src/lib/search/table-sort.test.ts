import { describe, expect, it } from "vitest";
import type { SearchSortKey } from "./search-url-state";
import {
  nextTableSort,
  nextTableSortAction,
  sortLabel,
  tableSortDirection,
  type TableSortColumn,
} from "./table-sort";

/** Les tris successifs de la recherche quand on clique `clicks` fois sur l'en-tête. */
function clicks(column: TableSortColumn, from: SearchSortKey | undefined, count: number) {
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
    expect(clicks("price", undefined, 4)).toEqual([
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

  it.each([undefined, "relevance", "score_desc", "beds_desc", "distance"] as const)(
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

  it("donne le libellé du menu « Tri », le défaut quand l'adresse n'en porte pas", () => {
    expect(sortLabel("price_asc")).toBe("Prix croissant");
    expect(sortLabel(undefined)).toBe("Mieux renseignées d’abord");
  });
});

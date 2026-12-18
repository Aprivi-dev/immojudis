import { SORT_OPTIONS } from "./search-filters";
import type { SearchSortKey } from "./search-url-state";

/** Colonnes du tableau des résultats dont l'en-tête trie la recherche. */
export type TableSortColumn = "price" | "saleDate" | "surface";

type TableSortDirection = "ascending" | "descending";

/**
 * Les tris de la recherche (`sort=` de l'adresse) par lesquels passe chaque colonne, clic après clic,
 * en recommençant au premier. Un tri qui n'est pas celui de la colonne mène au premier.
 */
const CLICK_CYCLES: Record<TableSortColumn, readonly SearchSortKey[]> = {
  price: ["price_asc", "price_desc"],
  saleDate: ["sale_date_asc", "newest"],
  // Un seul sens : le clic suivant rend le tri par défaut.
  surface: ["sqft_desc", "relevance"],
};

/** Sens des tris que pilotent les colonnes. */
const DIRECTIONS: Partial<Record<SearchSortKey, TableSortDirection>> = {
  price_asc: "ascending",
  price_desc: "descending",
  sale_date_asc: "ascending",
  newest: "descending",
  sqft_desc: "descending",
};

/** Sens dans lequel la colonne trie la recherche, ou `null` quand le tri n'est pas le sien. */
export function tableSortDirection(
  column: TableSortColumn,
  sort: SearchSortKey,
): TableSortDirection | null {
  return (CLICK_CYCLES[column].includes(sort) && DIRECTIONS[sort]) || null;
}

/** Le tri de la recherche après un clic sur l'en-tête de la colonne. */
export function nextTableSort(column: TableSortColumn, sort: SearchSortKey): SearchSortKey {
  const cycle = CLICK_CYCLES[column];
  return cycle[(cycle.indexOf(sort) + 1) % cycle.length];
}

/** Ce que fera le clic sur l'en-tête, pour son nom accessible (« trier par ordre croissant »). */
export function nextTableSortAction(column: TableSortColumn, sort: SearchSortKey): string {
  const next = nextTableSort(column, sort);
  const direction = tableSortDirection(column, next);
  if (direction === "ascending") return "trier par ordre croissant";
  if (direction === "descending") return "trier par ordre décroissant";
  return `revenir au tri « ${sortLabel(next)} »`;
}

/** Libellé d'un tri, celui du menu « Tri ». */
export function sortLabel(sort: SearchSortKey): string {
  return SORT_OPTIONS.find((option) => option.value === sort)?.label ?? sort;
}

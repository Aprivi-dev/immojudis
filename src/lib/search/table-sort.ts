import { SORT_OPTIONS } from "./search-filters";
import type { SearchSortKey } from "./search-url-state";

/** Colonnes du tableau des résultats dont l'en-tête trie la recherche. */
export type TableSortColumn = "price" | "saleDate" | "surface";

export type TableSortDirection = "ascending" | "descending";

/**
 * Les tris de la recherche (`sort=` de l'adresse) que chaque colonne pilote, dans l'ordre des clics :
 * le premier clic donne le premier sens, le suivant l'autre. La surface n'a qu'un sens : cliquée
 * quand elle trie déjà, elle rend le tri par défaut.
 */
const COLUMN_SORTS: Record<
  TableSortColumn,
  ReadonlyArray<{ sort: SearchSortKey; direction: TableSortDirection }>
> = {
  price: [
    { sort: "price_asc", direction: "ascending" },
    { sort: "price_desc", direction: "descending" },
  ],
  saleDate: [
    { sort: "sale_date_asc", direction: "ascending" },
    { sort: "newest", direction: "descending" },
  ],
  surface: [{ sort: "sqft_desc", direction: "descending" }],
};

const DEFAULT_SORT: SearchSortKey = "relevance";

/** Sens dans lequel la colonne trie la recherche, ou `null` quand le tri n'est pas le sien. */
export function tableSortDirection(
  column: TableSortColumn,
  sort: SearchSortKey | undefined,
): TableSortDirection | null {
  return COLUMN_SORTS[column].find((option) => option.sort === sort)?.direction ?? null;
}

/** Le tri de la recherche après un clic sur l'en-tête de la colonne. */
export function nextTableSort(
  column: TableSortColumn,
  sort: SearchSortKey | undefined,
): SearchSortKey {
  const options = COLUMN_SORTS[column];
  const current = options.findIndex((option) => option.sort === sort);
  if (current === -1) return options[0].sort;
  return options[current + 1]?.sort ?? (options.length > 1 ? options[0].sort : DEFAULT_SORT);
}

/** Ce que fera le clic sur l'en-tête, pour son nom accessible (« trier par ordre croissant »). */
export function nextTableSortAction(
  column: TableSortColumn,
  sort: SearchSortKey | undefined,
): string {
  const next = nextTableSort(column, sort);
  const direction = tableSortDirection(column, next);
  if (direction === "ascending") return "trier par ordre croissant";
  if (direction === "descending") return "trier par ordre décroissant";
  return `revenir au tri « ${sortLabel(next)} »`;
}

/** Libellé d'un tri, celui du menu « Tri ». */
export function sortLabel(sort: SearchSortKey | undefined): string {
  const key = sort ?? DEFAULT_SORT;
  return SORT_OPTIONS.find((option) => option.value === key)?.label ?? key;
}

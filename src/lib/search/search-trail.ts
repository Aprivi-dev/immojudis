import {
  SALES_PAGINATION_ID,
  SALES_RESULTS_ID,
  isCatalogueReturn,
  pathWithSearch,
  safeSalesReturnTo,
  saleDetailPath,
  searchParamsToRecord,
} from "@/lib/navigation";
import { RESULTS_VIEW_PARAM, parseResultsView, withResultsView } from "@/lib/search/results-view";
import {
  mergeSalesSearch,
  salesSearchSignature,
  salesSearchToUrlRecord,
  validateSalesSearch,
  type SalesSearchParams,
} from "@/lib/search/search-url-state";
import { UUID_PATTERN } from "@/lib/uuid";

/**
 * « 3 sur 24 dans votre recherche » : la fiche d'une vente ouverte depuis `/sales` (liste ou carte)
 * mène à la vente précédente et à la suivante de la page de résultats que la personne voyait.
 *
 * Seule source de l'ordre : `SearchPage` note ici, dans l'onglet (`sessionStorage`), les identifiants
 * de la page affichée, dans l'ordre de l'écran, avec la recherche qui les a donnés, le rang de la
 * première vente et le total annoncé. La fiche ne recalcule rien : elle retrouve sa place dans cette
 * liste. Rien ne passe par l'adresse (aucun identifiant en masse, aucun paramètre nouveau) et rien
 * n'existe côté serveur : un robot ne voit jamais cette navigation.
 *
 * Une seule recherche est gardée : la dernière affichée. La liste ne vaut que pour la recherche d'où
 * vient la fiche (son « Retour », `?from=`) ; une autre recherche, une autre origine (favoris,
 * tribunal…), une vente absente de la liste, une liste trop ancienne ou une valeur illisible ne
 * donnent aucune navigation.
 *
 * `sessionStorage` peut manquer ou refuser l'accès (navigation privée, stockage bloqué ou plein) :
 * l'écriture ne fait alors rien et la lecture ne rend rien.
 */
const SEARCH_TRAIL_KEY = "immojudis.search-trail";
/** Forme de la valeur gardée : une valeur d'une autre forme (ancienne version du site) est ignorée. */
const SEARCH_TRAIL_VERSION = 2;
/**
 * Âge au-delà duquel la liste gardée est ignorée. `sessionStorage` dure autant que l'onglet : sans
 * limite, une fiche ouverte des heures plus tard suivrait un ordre que la recherche ne donne plus
 * (ventes ajoutées, retirées ou adjugées entre-temps), et « 3 sur 24 » serait faux.
 */
const SEARCH_TRAIL_MAX_AGE_MS = 30 * 60_000;
/**
 * Plafond de la liste : une page de résultats en compte 24 par défaut. Une page plus longue n'est pas
 * gardée, et une valeur plus longue est ignorée (personne d'autre que `SearchPage` n'écrit ici).
 */
const SEARCH_TRAIL_MAX_SALES = 200;

export type SearchTrail = {
  version: typeof SEARCH_TRAIL_VERSION;
  /** La recherche, sous la forme de `searchTrailKey`. */
  search: string;
  /** Les ventes de la page affichée, dans l'ordre de l'écran. */
  saleIds: string[];
  /** Nombre de ventes avant cette page (pages précédentes de la même recherche). */
  offset: number;
  /** Total annoncé par la recherche ; `null` quand il n'est pas connu. */
  total: number | null;
  /** Moment de l'écriture (`Date.now()`), pour `SEARCH_TRAIL_MAX_AGE_MS`. */
  savedAt: number;
};

export type SearchTrailStep = {
  /** Rang de la vente dans la recherche, à partir de 1. */
  position: number;
  total: number | null;
  /** Fiche de la vente précédente ou suivante, avec la même origine ; absente en bout de page. */
  previousHref?: string;
  nextHref?: string;
  /**
   * En bout de page, quand la recherche a une page avant ou après : cette page de résultats, ouverte
   * sur la fin de sa liste (précédente) ou sur son début (suivante). Absente aux vrais bouts de la
   * recherche, et après la page chargée quand le total n'est pas connu.
   */
  previousPageHref?: string;
  nextPageHref?: string;
};

/** Les critères d'une recherche du catalogue (`/sales?…`), ou `undefined` pour toute autre page. */
function catalogueParams(returnTo: string): URLSearchParams | undefined {
  const safe = safeSalesReturnTo(returnTo);
  return isCatalogueReturn(safe) ? new URLSearchParams(safe.slice("/sales".length)) : undefined;
}

/**
 * Ce qui identifie une recherche : la règle des requêtes de `/sales` (`salesSearchSignature`), sans
 * la carte, un choix d'affichage qui ne change ni les résultats ni leur ordre.
 */
function trailKeyOf(search: SalesSearchParams): string {
  return salesSearchSignature({ ...search, map: undefined });
}

/** Ce qui identifie une recherche du catalogue (voir `trailKeyOf`) ; `undefined` pour toute autre page. */
export function searchTrailKey(returnTo: string): string | undefined {
  const params = catalogueParams(returnTo);
  return params && trailKeyOf(validateSalesSearch(searchParamsToRecord(params)));
}

/**
 * Note la page de résultats affichée (`returnTo` : l'adresse de la recherche, celle que portent les
 * liens des cartes). Le total ne descend jamais sous le rang de la dernière vente affichée : liste et
 * total sont deux lectures distinctes, et la fiche n'affichera pas « 25 sur 24 ».
 */
export function rememberSearchTrail({
  returnTo,
  saleIds,
  offset,
  total,
}: {
  returnTo: string;
  saleIds: readonly string[];
  offset: number;
  total: number | null;
}): void {
  const search = searchTrailKey(returnTo);
  if (!search || saleIds.length > SEARCH_TRAIL_MAX_SALES) return;
  const trail: SearchTrail = {
    version: SEARCH_TRAIL_VERSION,
    search,
    saleIds: [...saleIds],
    offset,
    total: total == null ? null : Math.max(total, offset + saleIds.length),
    savedAt: Date.now(),
  };
  try {
    window.sessionStorage.setItem(SEARCH_TRAIL_KEY, JSON.stringify(trail));
  } catch {
    // Stockage indisponible : les fiches s'ouvrent sans navigation, comme avant.
  }
}

/** Déconnexion : l'onglet oublie la page de résultats du compte. */
export function forgetSearchTrail(): void {
  try {
    window.sessionStorage.removeItem(SEARCH_TRAIL_KEY);
  } catch {
    // Stockage inaccessible : rien n'y a été gardé.
  }
}

/** La valeur brute gardée dans l'onglet, ou `null` (à lire avec `parseSearchTrail`). */
export function readSearchTrail(): string | null {
  try {
    return window.sessionStorage.getItem(SEARCH_TRAIL_KEY);
  } catch {
    return null;
  }
}

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

/**
 * La liste gardée (`raw`, voir `readSearchTrail`), ou `null` quand elle est absente, illisible, d'une
 * autre forme ou plus ancienne que `SEARCH_TRAIL_MAX_AGE_MS` à l'instant `now`.
 */
export function parseSearchTrail(raw: string | null, now = Date.now()): SearchTrail | null {
  if (!raw) return null;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null) return null;
  const trail = value as Partial<Record<keyof SearchTrail, unknown>>;
  if (
    trail.version !== SEARCH_TRAIL_VERSION ||
    typeof trail.search !== "string" ||
    !Array.isArray(trail.saleIds) ||
    trail.saleIds.length > SEARCH_TRAIL_MAX_SALES ||
    !trail.saleIds.every((id) => typeof id === "string" && UUID_PATTERN.test(id)) ||
    !isCount(trail.offset) ||
    (trail.total !== null && !isCount(trail.total)) ||
    !isCount(trail.savedAt) ||
    // Dans les deux sens : une horloge reculée depuis l'écriture ne rend pas la liste éternelle.
    Math.abs(now - trail.savedAt) > SEARCH_TRAIL_MAX_AGE_MS
  ) {
    return null;
  }
  return trail as SearchTrail;
}

/**
 * Une autre page de résultats de la recherche `params`, construite comme les liens de la pagination
 * de `/sales` (critères validés, affichage en cartes ou en tableau conservé), ouverte sur `anchor`.
 */
function resultsPageHref(
  params: URLSearchParams,
  search: SalesSearchParams,
  page: number,
  anchor: string,
): string {
  const record = salesSearchToUrlRecord(mergeSalesSearch(search, { page }));
  const view = parseResultsView(params.get(RESULTS_VIEW_PARAM));
  return `${pathWithSearch("/sales", withResultsView(record, view))}#${anchor}`;
}

/**
 * La place de la fiche `saleId` dans la liste gardée (`trail`, voir `parseSearchTrail`), quand cette
 * liste est celle de la recherche d'où vient la fiche (`returnTo`, son « Retour »). `null` sinon, et
 * aussi quand il n'y a rien à parcourir : ni vente voisine, ni autre page de la recherche.
 */
export function searchTrailStep(
  trail: SearchTrail | null,
  saleId: string,
  returnTo: string | undefined,
): SearchTrailStep | null {
  // Sans origine, la fiche revient au catalogue sans critère (voir `salesReturnHref`).
  const origin = returnTo ?? "/sales";
  const params = catalogueParams(origin);
  if (!trail || !params) return null;
  const search = validateSalesSearch(searchParamsToRecord(params));
  if (trail.search !== trailKeyOf(search)) return null;
  const index = trail.saleIds.indexOf(saleId);
  if (index < 0) return null;
  const previousId = trail.saleIds[index - 1];
  const nextId = trail.saleIds[index + 1];
  const page = search.page ?? 1;
  // Total inconnu : rien ne dit qu'une page suit (la pagination de `/sales` n'en propose pas non plus).
  const morePages = trail.total !== null && trail.offset + trail.saleIds.length < trail.total;
  const step: SearchTrailStep = {
    position: trail.offset + index + 1,
    total: trail.total,
    previousHref: previousId === undefined ? undefined : saleDetailPath(previousId, origin),
    nextHref: nextId === undefined ? undefined : saleDetailPath(nextId, origin),
    previousPageHref:
      previousId === undefined && page > 1
        ? resultsPageHref(params, search, page - 1, SALES_PAGINATION_ID)
        : undefined,
    nextPageHref:
      nextId === undefined && morePages
        ? resultsPageHref(params, search, page + 1, SALES_RESULTS_ID)
        : undefined,
  };
  const anyLink = step.previousHref ?? step.nextHref ?? step.previousPageHref ?? step.nextPageHref;
  return anyLink === undefined ? null : step;
}

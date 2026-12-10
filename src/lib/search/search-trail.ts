import { safeSalesReturnTo, saleDetailPath } from "@/lib/navigation";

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
 * tribunal…), une vente absente de la liste ou une valeur illisible ne donnent aucune navigation.
 *
 * `sessionStorage` peut manquer ou refuser l'accès (navigation privée, stockage bloqué ou plein) :
 * l'écriture ne fait alors rien et la lecture ne rend rien.
 */
const SEARCH_TRAIL_KEY = "immojudis.search-trail";
/** Forme de la valeur gardée : une valeur d'une autre forme (ancienne version du site) est ignorée. */
const SEARCH_TRAIL_VERSION = 1;
/**
 * Carte ouverte (`?map=true`) : un choix d'affichage, qui ne change ni les résultats ni leur ordre.
 * « Voir le détail » de la carte l'ajoute à l'origine (`popupDetailUrl`), la liste du bureau non.
 */
const MAP_PARAM = "map";

type SearchTrail = {
  version: typeof SEARCH_TRAIL_VERSION;
  /** La recherche, sous la forme de `searchTrailKey`. */
  search: string;
  /** Les ventes de la page affichée, dans l'ordre de l'écran. */
  saleIds: string[];
  /** Nombre de ventes avant cette page (pages précédentes de la même recherche). */
  offset: number;
  /** Total annoncé par la recherche ; `null` quand il n'est pas connu. */
  total: number | null;
};

export type SearchTrailStep = {
  /** Rang de la vente dans la recherche, à partir de 1. */
  position: number;
  total: number | null;
  /** Fiche de la vente précédente ou suivante, avec la même origine ; absente en bout de page. */
  previousHref?: string;
  nextHref?: string;
};

/**
 * Ce qui identifie une recherche du catalogue : son adresse validée, sans le choix de la carte et
 * avec ses paramètres triés. `undefined` pour toute autre page.
 */
export function searchTrailKey(returnTo: string): string | undefined {
  const safe = safeSalesReturnTo(returnTo);
  if (safe !== "/sales" && !safe?.startsWith("/sales?")) return undefined;
  const params = new URLSearchParams(safe.slice("/sales".length));
  params.delete(MAP_PARAM);
  params.sort();
  const query = params.toString();
  return query ? `/sales?${query}` : "/sales";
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
  if (!search) return;
  const trail: SearchTrail = {
    version: SEARCH_TRAIL_VERSION,
    search,
    saleIds: [...saleIds],
    offset,
    total: total == null ? null : Math.max(total, offset + saleIds.length),
  };
  try {
    window.sessionStorage.setItem(SEARCH_TRAIL_KEY, JSON.stringify(trail));
  } catch {
    // Stockage indisponible : les fiches s'ouvrent sans navigation, comme avant.
  }
}

/** La valeur brute gardée dans l'onglet, ou `null` (à lire avec `searchTrailStep`). */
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

function parseSearchTrail(raw: string | null): SearchTrail | null {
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
    !trail.saleIds.every((id) => typeof id === "string") ||
    !isCount(trail.offset) ||
    (trail.total !== null && !isCount(trail.total))
  ) {
    return null;
  }
  return trail as SearchTrail;
}

/**
 * La place de la fiche `saleId` dans la liste gardée (`raw`, voir `readSearchTrail`), quand cette
 * liste est celle de la recherche d'où vient la fiche (`returnTo`, son « Retour »). `null` sinon, et
 * aussi quand il n'y a ni vente précédente ni suivante dans la page : rien à parcourir.
 */
export function searchTrailStep(
  raw: string | null,
  saleId: string,
  returnTo: string | undefined,
): SearchTrailStep | null {
  const trail = parseSearchTrail(raw);
  // Sans origine, la fiche revient au catalogue sans critère (voir `salesReturnHref`).
  const origin = returnTo ?? "/sales";
  if (!trail || trail.search !== searchTrailKey(origin)) return null;
  const index = trail.saleIds.indexOf(saleId);
  if (index < 0) return null;
  const previousId = trail.saleIds[index - 1];
  const nextId = trail.saleIds[index + 1];
  if (previousId === undefined && nextId === undefined) return null;
  return {
    position: trail.offset + index + 1,
    total: trail.total,
    previousHref: previousId === undefined ? undefined : saleDetailPath(previousId, origin),
    nextHref: nextId === undefined ? undefined : saleDetailPath(nextId, origin),
  };
}

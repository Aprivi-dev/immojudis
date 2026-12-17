/**
 * Interrupteur « Masquer les ventes contraires à mes points à écarter » de /sales, retenu le temps de
 * l'onglet : `sessionStorage` seulement, jamais `localStorage`. La valeur gardée tient en deux cases
 * et un numéro de version : aucun des points du compte n'est écrit ici, ils restent dans son profil.
 * Elle n'est écrite qu'au clic de la personne, jamais par défaut, et ne sort pas du navigateur (ni
 * adresse, ni alerte, ni export, ni mesure d'audience). Seul ce module lit et écrit cette clé.
 *
 * Une valeur absente, illisible ou d'une autre version donne l'état par défaut (rien n'est masqué).
 * `sessionStorage` peut manquer ou refuser l'accès : le choix ne vaut alors que pour la page.
 */
const FILTER_STATE_KEY = "immojudis.excluded-points-filter";
const FILTER_STATE_VERSION = 1;

export type FilterState = {
  /** Masquer les ventes contraires. */
  hide: boolean;
  /** Masquer aussi celles dont l'occupation n'est pas précisée. */
  hideUnknownOccupancy: boolean;
};

export const DEFAULT_FILTER_STATE: FilterState = { hide: false, hideUnknownOccupancy: false };

/** L'état gardé dans `raw` (voir `readFilterState`), ou l'état par défaut. */
export function parseFilterState(raw: string | null): FilterState {
  if (!raw) return DEFAULT_FILTER_STATE;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return DEFAULT_FILTER_STATE;
  }
  if (typeof value !== "object" || value === null) return DEFAULT_FILTER_STATE;
  const { version, hide, hideUnknownOccupancy } = value as Record<string, unknown>;
  return version === FILTER_STATE_VERSION &&
    typeof hide === "boolean" &&
    typeof hideUnknownOccupancy === "boolean"
    ? { hide, hideUnknownOccupancy }
    : DEFAULT_FILTER_STATE;
}

/** Valeur d'un onglet qui a refusé l'écriture : elle vaut pour cette page seulement. */
let pageOnlyValue: string | undefined;

function storedValue(): string | null {
  if (pageOnlyValue !== undefined) return pageOnlyValue;
  try {
    return window.sessionStorage.getItem(FILTER_STATE_KEY);
  } catch {
    return null;
  }
}

const listeners = new Set<() => void>();
let snapshot: { raw: string | null; state: FilterState } | null = null;

/** L'état de l'onglet ; le même objet tant que la valeur gardée ne change pas (`useSyncExternalStore`). */
export function readFilterState(): FilterState {
  const raw = storedValue();
  if (snapshot?.raw !== raw) snapshot = { raw, state: parseFilterState(raw) };
  return snapshot.state;
}

/** Choix de la personne : gardé dans l'onglet, puis annoncé aux écrans abonnés. */
export function writeFilterState(state: FilterState): void {
  // Champs nommés un à un : rien d'autre que les deux cases n'entre dans l'onglet.
  const raw = JSON.stringify({
    version: FILTER_STATE_VERSION,
    hide: state.hide,
    hideUnknownOccupancy: state.hideUnknownOccupancy,
  });
  try {
    window.sessionStorage.setItem(FILTER_STATE_KEY, raw);
    pageOnlyValue = undefined;
  } catch {
    pageOnlyValue = raw;
  }
  notify();
}

/** Déconnexion : l'onglet oublie l'état (le compte suivant repart de l'état par défaut). */
export function forgetFilterState(): void {
  pageOnlyValue = undefined;
  try {
    window.sessionStorage.removeItem(FILTER_STATE_KEY);
  } catch {
    // Stockage inaccessible : rien n'y a été gardé.
  }
  notify();
}

function notify() {
  for (const listener of listeners) listener();
}

export function subscribeFilterState(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

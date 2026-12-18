import {
  AGENDA_VIEW,
  RESULTS_VIEW_PARAM,
  mergeSalesSearch,
  salesSearchToUrlRecord,
  sortImposedByView,
  type SalesSearchParams,
  type SalesSearchUrlRecord,
} from "./search-url-state";

/**
 * Affichage des résultats de `/sales` : cartes (par défaut), liste (`?view=list`), qui est le
 * tableau sur écran large et la liste dense en dessous, ou agenda (`?view=agenda`), les ventes
 * regroupées par jour de vente. Le choix vit dans l'adresse, à côté des filtres, mais n'entre ni
 * dans `SalesSearchParams` ni dans la clé des requêtes : passer des cartes à la liste ne relance
 * aucune recherche et ne change ni l'export ni les alertes. L'agenda, lui, impose son tri
 * (`sortImposedByView`) : le choisir depuis un autre tri relance la recherche avec ce tri, écrit dans
 * l'adresse.
 */
export type ResultsView = "cards" | "list" | typeof AGENDA_VIEW;

/** Ce que la page rend pour un affichage, selon la largeur de l'écran. */
export type DisplayedResultsView = "cards" | "dense" | "table" | typeof AGENDA_VIEW;

/**
 * Toute valeur inconnue ou absente donne les cartes. `table`, l'ancienne valeur du tableau, est lue
 * comme `list` : les adresses déjà partagées gardent leur affichage.
 */
export function parseResultsView(value: string | null | undefined): ResultsView {
  if (value === AGENDA_VIEW) return AGENDA_VIEW;
  return value === "list" || value === "table" ? "list" : "cards";
}

/**
 * L'affichage d'une adresse. Paramètre répété : la dernière valeur, comme la recherche lit ses
 * critères (`searchParamsToRecord`) ; l'affichage et le tri qu'il impose disent la même chose.
 */
export function resultsViewOf(params: URLSearchParams): ResultsView {
  return parseResultsView(params.getAll(RESULTS_VIEW_PARAM).at(-1));
}

/** Ajoute le choix d'affichage à une adresse de recherche ; les cartes n'écrivent rien. */
export function withResultsView(
  record: SalesSearchUrlRecord,
  view: ResultsView,
): SalesSearchUrlRecord {
  return { ...record, [RESULTS_VIEW_PARAM]: view === "cards" ? undefined : view };
}

export function effectiveResultsView(view: ResultsView, isDesktop: boolean): DisplayedResultsView {
  if (view !== "list") return view;
  return isDesktop ? "table" : "dense";
}

/**
 * Adresse de la recherche `search` dans l'affichage `view`. `sorted` : l'affichage impose un autre tri
 * que celui de la recherche ; l'adresse le prend et revient à la première page, comme pour un tri
 * choisi.
 */
export function resultsViewAddress(
  search: SalesSearchParams,
  view: ResultsView,
): { record: SalesSearchUrlRecord; sorted: boolean } {
  const imposed = sortImposedByView(view);
  const sorted = imposed !== undefined && search.sort !== imposed;
  const next = sorted ? mergeSalesSearch(search, { sort: imposed }) : search;
  return { record: withResultsView(salesSearchToUrlRecord(next), view), sorted };
}

/**
 * Conserve l'affichage de l'adresse courante dans une nouvelle adresse de recherche : modifier un
 * filtre ou le tri ne doit pas ramener les cartes. À appeler dans le navigateur seulement.
 */
export function keepCurrentResultsView(record: SalesSearchUrlRecord): SalesSearchUrlRecord {
  return withResultsView(record, resultsViewOf(new URLSearchParams(window.location.search)));
}

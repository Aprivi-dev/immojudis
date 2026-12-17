import type { SalesSearchUrlRecord } from "./search-url-state";

/**
 * Affichage des résultats de `/sales` : cartes (par défaut) ou liste (`?view=list`), qui est le
 * tableau sur écran large et la liste dense en dessous. Le choix vit dans l'adresse, à côté des
 * filtres, mais n'entre ni dans `SalesSearchParams` ni dans la clé des requêtes : changer
 * d'affichage ne relance aucune recherche et ne change ni l'export ni les alertes.
 */
export const RESULTS_VIEW_PARAM = "view";

export type ResultsView = "cards" | "list";

/** Ce que la page rend pour un affichage, selon la largeur de l'écran. */
export type DisplayedResultsView = "cards" | "dense" | "table";

/**
 * Toute valeur inconnue ou absente donne les cartes. `table`, l'ancienne valeur du tableau, est lue
 * comme `list` : les adresses déjà partagées gardent leur affichage.
 */
export function parseResultsView(value: string | null | undefined): ResultsView {
  return value === "list" || value === "table" ? "list" : "cards";
}

/** Ajoute le choix d'affichage à une adresse de recherche ; les cartes n'écrivent rien. */
export function withResultsView(
  record: SalesSearchUrlRecord,
  view: ResultsView,
): SalesSearchUrlRecord {
  return { ...record, [RESULTS_VIEW_PARAM]: view === "list" ? "list" : undefined };
}

/** La liste est un tableau sur écran large, une liste dense en dessous. */
export function effectiveResultsView(view: ResultsView, isDesktop: boolean): DisplayedResultsView {
  if (view === "cards") return "cards";
  return isDesktop ? "table" : "dense";
}

/**
 * Conserve l'affichage de l'adresse courante dans une nouvelle adresse de recherche : modifier un
 * filtre ou le tri ne doit pas ramener les cartes. À appeler dans le navigateur seulement.
 */
export function keepCurrentResultsView(record: SalesSearchUrlRecord): SalesSearchUrlRecord {
  const current = parseResultsView(
    new URLSearchParams(window.location.search).get(RESULTS_VIEW_PARAM),
  );
  return withResultsView(record, current);
}

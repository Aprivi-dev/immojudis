import { countActiveSearchFilters } from "./active-search-filters";
import { placeFromSearchText, type SearchTextPlace } from "./french-geo-search";
import type { SalesSearchParams } from "./search-url-state";

/**
 * Le lieu qu'une alerte suit pour cette recherche : son texte (`query`) y devient une ville, un
 * département ou un code postal, sauf si la recherche a déjà un lieu de ce genre. `query` ne garde que ce
 * qu'aucun de ces critères ne porte (une région, plusieurs départements).
 */
export function alertPlaceFromSearch(search: SalesSearchParams): SearchTextPlace {
  const { department, city } = search;
  const typed = placeFromSearchText(search.query);
  // Un autre département que celui déjà choisi reste du texte : l'évaluation applique les deux.
  const otherDepartment =
    department && typed.department && department !== typed.department
      ? typed.department
      : undefined;
  return {
    department: department || typed.department,
    city: city || typed.city,
    postalCode: typed.postalCode,
    query: typed.query ?? otherDepartment,
  };
}

/** Critères de recherche que les alertes ne savent pas suivre, et leur nom. */
const UNFOLLOWED_CRITERIA: Partial<Record<keyof SalesSearchParams, string>> = {
  // Avec une ville choisie à part, le texte tapé n'a plus de place dans l'alerte.
  query: "texte de la recherche",
  // Une alerte ne regarde que les ventes ouvertes.
  transactionType: "ventes passées ou autres transactions",
  viewport: "zone affichée sur la carte",
  homeTypes: "plusieurs types de bien à la fois",
  minPrice: "mise à prix minimum",
  maxSqft: "surface maximum",
  minBeds: "chambres",
  minBaths: "salles de bain",
  keywords: "mots-clés",
  yearBuilt: "année de construction",
  openHouse: "visite renseignée",
  visitSoon: "visite dans les 7 jours",
  // Une alerte compare à la valeur estimée en pourcentage (`min_market_discount_pct`), pas à la bande publique.
  belowRange: "mise à prix sous la fourchette",
  noPointsToVerify: "sans point à vérifier",
};

function isUnfollowed(search: SalesSearchParams, key: keyof SalesSearchParams): boolean {
  if (key === "query") return Boolean(search.city && placeFromSearchText(search.query).city);
  if (key === "homeTypes") return (search.homeTypes?.length ?? 0) > 1;
  if (key === "transactionType" && search.transactionType === "for_sale") return false;
  return Boolean(search[key]);
}

function unfollowedKeys(search: SalesSearchParams): Array<keyof SalesSearchParams> {
  const keys = Object.keys(UNFOLLOWED_CRITERIA) as Array<keyof SalesSearchParams>;
  return keys.filter((key) => isUnfollowed(search, key));
}

/**
 * Les critères actifs qu'une alerte créée depuis cette recherche ne suivra pas, à dire avant de la créer.
 * Un critère ajouté à la recherche mais pas aux alertes s'ajoute à `UNFOLLOWED_CRITERIA`.
 */
export function unfollowedAlertCriteria(search: SalesSearchParams): string[] {
  return unfollowedKeys(search).map((key) => UNFOLLOWED_CRITERIA[key] ?? key);
}

/** « Non suivi par l’alerte : chambres, mots-clés. », ou `null` quand elle suit tous les critères. */
export function unfollowedAlertNote(search: SalesSearchParams): string | null {
  const labels = unfollowedAlertCriteria(search);
  return labels.length ? `Non suivi par l’alerte : ${labels.join(", ")}.` : null;
}

/** Critères actifs que l'alerte suivra : à zéro, elle préviendrait de toutes les ventes. */
export function countAlertableSearchFilters(search: SalesSearchParams): number {
  // « À venir » : toutes les alertes le font déjà, il ne réduit rien.
  const followed: SalesSearchParams = { ...search, status: undefined };
  for (const key of unfollowedKeys(search)) delete followed[key];
  return countActiveSearchFilters(followed);
}

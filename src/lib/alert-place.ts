import { normalizePostalCode } from "@/lib/postal-codes";
import { frenchSearchTerms, resolveFrenchGeoSearch } from "@/lib/search/french-geo-search";
import type { UserAlert } from "@/lib/types";

/** Le code postal suivi par une alerte (`advanced_criteria.postal_code`), ou `null`. */
export function alertPostalCode(
  alert: Partial<Pick<UserAlert, "advanced_criteria">>,
): string | null {
  const value = alert.advanced_criteria?.postal_code;
  return typeof value === "string" ? normalizePostalCode(value) || null : null;
}

/** Les mots du critère « tribunal » d'une alerte (`advanced_criteria.tribunal`) ; aucun : pas de critère. */
export function alertTribunalTerms(tribunal: unknown): string[] {
  return typeof tribunal === "string" ? frenchSearchTerms(tribunal) : [];
}

/**
 * Le texte d'une alerte (`advanced_criteria.query`) que l'évaluation ignore, faute d'y lire un département, une
 * région ou un code postal (« maison Lyon ») ; `null` s'il est lu, ou absent.
 */
export function ignoredAlertQuery(query: unknown): string | null {
  const scope = resolveFrenchGeoSearch(typeof query === "string" ? query : null);
  return scope.kind === "text" ? scope.text : null;
}

/** Le texte ignoré d'une alerte qui n'a aucun autre lieu : elle suit toute la France. `null` pour les autres. */
export function nationwideAlertQuery(
  alert: Pick<UserAlert, "city" | "department" | "watched_zone_id" | "advanced_criteria">,
): string | null {
  const hasPlace =
    alert.city ||
    alert.department ||
    alert.watched_zone_id ||
    alertPostalCode(alert) ||
    alertTribunalTerms(alert.advanced_criteria?.tribunal).length > 0;
  return hasPlace ? null : ignoredAlertQuery(alert.advanced_criteria?.query);
}

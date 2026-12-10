/**
 * Règle du repli sur la médiane DVF agrégée, validée par le propriétaire le 10/12/2026 (n° 50) : la
 * commune, sinon l'intercommunalité, chacune avec au moins `DVF_STATISTICS_MIN_SALES` ventes ; jamais
 * le département ; sinon aucun prix de marché. Sans dépendance serveur : la fiche et le rapport la
 * relisent sur les estimations déjà stockées.
 */

/**
 * Nombre minimal de ventes pour qu'une médiane agrégée soit retenue, à la commune comme à
 * l'intercommunalité. En dessous, aucun prix de marché n'est donné.
 */
export const DVF_STATISTICS_MIN_SALES = 6;

/** Échelles d'une médiane de repli. Le département n'en fait plus partie. */
export type DvfFallbackLevel = "commune" | "epci";

export function isDvfFallbackLevel(value: unknown): value is DvfFallbackLevel {
  return value === "commune" || value === "epci";
}

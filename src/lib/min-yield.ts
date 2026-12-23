/**
 * Le rendement minimal demandé, ou `null` : 0 ne demande rien, une alerte enregistrée peut le porter.
 * Seul dans son module : l'adresse de la recherche l'importe, et elle est chargée sur toutes les pages.
 */
export function activeMinYield(minYield: number | null | undefined): number | null {
  return minYield != null && minYield > 0 ? minYield : null;
}

/**
 * « Mes points à écarter » : la liste fermée des points, leurs libellés et l'ancre du réglage, seule
 * source. Module à part des règles (`excluded-points.ts`) : le réglage du compte et le profil
 * d'investisseur, chargés dans le navigateur, n'ont besoin que de la liste ; les règles tirent la
 * procédure et l'occupation avec elles.
 * Les mêmes clés sont écrites dans la contrainte de la base (migration 20261227100000 ; un test les
 * compare).
 */

/** Liste fermée des points, dans l'ordre d'affichage. */
export const EXCLUDED_POINTS = [
  "occupied",
  "rented",
  "judicial_partition",
  "no_visit",
  "major_works_or_defects",
  "easement",
  "asbestos",
] as const;

export type ExcludedPoint = (typeof EXCLUDED_POINTS)[number];

export const EXCLUDED_POINT_LABELS: Record<ExcludedPoint, string> = {
  occupied: "Bien occupé",
  rented: "Bien loué",
  judicial_partition: "Licitation",
  no_visit: "Aucune visite annoncée",
  major_works_or_defects: "Travaux importants ou désordres signalés",
  easement: "Servitude",
  asbestos: "Amiante",
};

/** Ancre du réglage dans `/compte` : le lien « Modifier mes points à écarter » du bilan y mène. */
export const EXCLUDED_POINTS_ANCHOR = "points-a-ecarter";

/** Les points de la liste présents parmi ces valeurs, dans l'ordre de la liste, chacun une fois. */
export function excludedPointsInOrder(values: readonly unknown[]): ExcludedPoint[] {
  return EXCLUDED_POINTS.filter((key) => values.includes(key));
}

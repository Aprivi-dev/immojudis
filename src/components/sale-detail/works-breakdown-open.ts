/**
 * « Ouvrir le détail des travaux » (`VisitChecklist`) ouvre le panneau « Détail de vos travaux »
 * (`WorksBreakdownPanel`), même replié par la personne. Un module à part : la liste, toujours
 * chargée, n'importe pas le panneau, chargé à la demande. Un panneau monté après la demande s'ouvre
 * de lui-même, puisqu'il a des postes.
 */
const listeners = new Set<() => void>();

export function requestWorksBreakdownOpen() {
  listeners.forEach((listener) => listener());
}

/** Abonne le panneau monté ; renvoie le désabonnement. */
export function onWorksBreakdownOpenRequest(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Consignation exigée pour enchérir au tribunal (art. R322-41 CPCE) : 10 % de la mise à prix, 3 000 €
 * minimum. Module sans dépendance : la lecture de la procédure, chargée presque partout, la reprend
 * sans embarquer les barèmes et les textes du régime de frais.
 */
export const TRIBUNAL_CONSIGNATION_RULE = { rate: 0.1, minimum: 3_000 };

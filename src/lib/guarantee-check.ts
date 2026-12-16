/**
 * Les mots qui disent où lever un doute sur le montant de la garantie pour enchérir, partout où il
 * s'écrit, sur la fiche comme dans les rapports. Module sans dépendance : les composants du
 * navigateur l'importent sans alourdir leur JavaScript.
 */

/** Ce qu'il reste à faire d'un montant publié que la règle légale écarte (`guaranteeGapEur`). */
export const GUARANTEE_GAP_TO_CHECK = "écart à vérifier";

/** Le document d'une vente au tribunal où se vérifient la garantie et le délai de paiement. */
export const SALE_CONDITIONS_BOOK = "le cahier des conditions de vente";

export const GUARANTEE_CHECK_IN_CAHIER = `à vérifier dans ${SALE_CONDITIONS_BOOK}`;

/**
 * Fin de phrase d'un montant publié que la règle légale écarte, partout où la garantie calculée est
 * écrite à côté de lui.
 */
export const GUARANTEE_GAP_CHECK = `${GUARANTEE_GAP_TO_CHECK} dans ${SALE_CONDITIONS_BOOK}`;

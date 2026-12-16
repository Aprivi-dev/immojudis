/**
 * Où lever un doute sur le montant de la garantie pour enchérir. Module sans dépendance : le
 * planificateur (`fee-regime-definitions.ts`) et les Caractéristiques l'importent sans alourdir le
 * JavaScript du navigateur.
 */
export const GUARANTEE_CHECK_IN_CAHIER = "à vérifier dans le cahier des conditions de vente";

/**
 * Fin de phrase d'un montant publié que la règle légale écarte (`guaranteeGapEur`), partout où la
 * garantie calculée est écrite à côté de lui.
 */
export const GUARANTEE_GAP_CHECK = `écart ${GUARANTEE_CHECK_IN_CAHIER}`;

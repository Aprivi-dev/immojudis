/**
 * Durées de fraîcheur d'une recherche lue en entier (carte, liste filtrée par les points à écarter).
 * La mémoire d'une lecture doit rester plus courte que la relecture automatique : sinon la relecture
 * resservirait la lecture gardée au lieu de relire la base.
 */

/** Relecture automatique de la page : quelques milliers de lignes, moins souvent qu'une page de résultats. */
export const WHOLE_SEARCH_REFRESH_MS = 5 * 60_000;

/** Mémoire d'une lecture filtrée (`search-service`) : changer de page ne la relit pas. */
export const RECENT_READ_MS = WHOLE_SEARCH_REFRESH_MS / 5;

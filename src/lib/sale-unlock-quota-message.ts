/**
 * Phrase du déblocage du compte gratuit déjà utilisé : la carte de la fiche, la réponse 409 de
 * `POST /api/sales/[id]/unlock` et l'erreur qu'en tire le client. Module à part plutôt que dans `sale-unlocks.ts` : ce dernier est
 * chargé par des pages qui ne débloquent rien (l'annonce d'exemple), qui recevraient la phrase.
 */
export const SALE_UNLOCK_QUOTA_MESSAGE = "Votre déblocage gratuit a servi pour une autre vente.";

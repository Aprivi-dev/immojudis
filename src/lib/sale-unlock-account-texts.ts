/*
 * Le déblocage du compte gratuit, dit à un compte déjà créé : la carte de la liste pour un compte
 * gratuit (`listing-text.ts`), la fin de l'essai sur /compte et par email (`launch-offer-end-lists.ts`).
 * À part de `sale-unlocks.ts`, que charge la fiche d'une vente, qui n'en a pas besoin.
 *
 * Les comptes créés avant `AUTO_UNLOCK_MIN_TERMS_VERSION` gardent le choix de la vente
 * (`sale-auto-unlock.ts`) : la formule des visiteurs, « la première fiche que vous ouvrez une fois connecté »
 * (`FIRST_OPENED_SALE_TEXT`), serait fausse pour eux. L'ancienne formule reste ici en attendant une
 * décision du propriétaire.
 */

/** Ce que le compte gratuit permet de débloquer, dit à un compte déjà créé. */
export const ACCOUNT_UNLOCK_TEXT = "une vente à débloquer";

/** `FREE_ACCESS_LINE` pour un compte déjà créé. */
export const ACCOUNT_ACCESS_LINE = `Gratuit, sans carte bancaire · ${ACCOUNT_UNLOCK_TEXT}`;

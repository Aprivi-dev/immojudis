/*
 * Le déblocage du compte gratuit, dit à qui n'a pas encore de compte. Repris par `sale-unlocks.ts`,
 * qui reste le point d'entrée de ces textes. À part pour la fiche d'une vente : elle affiche la ligne
 * d'accès sans charger le reste de `sale-unlocks.ts` ni `plans.ts` (budget de JavaScript client,
 * voir `check-build-budgets.mjs`). Le même texte, dit à un compte déjà créé :
 * `sale-unlock-account-texts.ts`.
 */

/**
 * La vente que le compte gratuit débloque : pour un compte créé sous les conditions générales
 * actuelles, le déblocage s'applique de lui-même à la première fiche ouverte (article 2,
 * `sale-auto-unlock.ts`). Une seule formule (décision du propriétaire du 09/12/2026) : jamais l'idée
 * d'une vente choisie.
 */
export const FIRST_OPENED_SALE_TEXT = "la première fiche que vous ouvrez une fois connecté";

/** Ce que le compte gratuit permet de débloquer, en quelques mots. */
export const FREE_UNLOCK_TEXT = `le déblocage de ${FIRST_OPENED_SALE_TEXT}`;

/** La même chose dans une liste de ce que l'offre gratuite comprend (accueil, /offres). */
export const FREE_ANALYSIS_FEATURE =
  "L’analyse complète d’une vente : la première que vous ouvrez une fois connecté";

/**
 * Ce que le compte gratuit coûte et donne, en une ligne (fiche publique d'une vente, annonce exemple).
 * Les offres expliquent ce que le déblocage ouvre.
 */
export const FREE_ACCESS_LINE = `Gratuit et sans carte bancaire. Le compte débloque ${FIRST_OPENED_SALE_TEXT}.`;

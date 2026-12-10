/*
 * Les deux libellés courts de l'essai gratuit à l'inscription. Repris par `launch-offer.ts`, qui
 * reste le point d'entrée des textes de l'essai et en décrit les règles. À part pour la fiche d'une
 * vente : elle les affiche sans charger les autres textes de l'essai (budget de JavaScript client,
 * voir `check-build-budgets.mjs`).
 */

import { ANALYSIS_TRIAL_DAYS } from "@/lib/analysis-offer";

/** Nom court de l'essai, pour les badges et les titres. */
export const LAUNCH_OFFER_LABEL = `Essai gratuit de ${ANALYSIS_TRIAL_DAYS} jours`;

/**
 * Résumé d'une ligne pour un visiteur, toujours accompagné du texte complet sur la même page ou d'un
 * lien (bannière repliable de /sales, premier écran de l'accueil).
 */
export const LAUNCH_OFFER_SHORT_TEXT = `Inscription gratuite : ${ANALYSIS_TRIAL_DAYS} jours d’accès à l’offre Analyse, sans carte bancaire`;

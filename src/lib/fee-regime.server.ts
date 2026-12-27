import "server-only";
import { serverEnv, type EnvSource } from "@/lib/env";
import { parseOpenFeeRegimes } from "@/lib/fee-regime";
import { ceilingScopeNoteText, ceilingTermWithScopeText } from "@/lib/fee-regime-labels";
import type { FeeRegimeKey } from "@/lib/fee-regime-open";
import { FIRST_OPENED_SALE_TEXT } from "@/lib/sale-unlock-visitor-texts";

/**
 * Les régimes de frais dont le plafond est ouvert, lus dans `CEILING_FEE_REGIMES_OPEN` côté
 * serveur : la fiche de la vente, le rapport enregistré et son PDF s'appuient tous sur cette lecture
 * (voir `parseOpenFeeRegimes` : variable absente, tous les régimes définis ; présente, ceux qu'elle
 * liste, le tribunal toujours).
 */
export function openFeeRegimesFromEnv(env?: EnvSource): FeeRegimeKey[] {
  // Lecture par `env.ts`, qui garde la différence entre variable absente et variable vide.
  return parseOpenFeeRegimes(serverEnv(env).ceilingFeeRegimes.open);
}

/**
 * Ce que les composants du navigateur ont besoin de savoir de l'interrupteur par régime : les
 * régimes ouverts (cartes de résultats) et la note qui dit où le plafond existe (accueil du compte).
 * Lu sur le serveur et passé à `FeeRegimesProvider` ; le texte est composé ici pour ne pas embarquer
 * le vocabulaire des régimes dans le navigateur.
 */
export function feeRegimesSettingsFromEnv(env?: EnvSource): {
  open: FeeRegimeKey[];
  scopeNote: string;
} {
  const open = openFeeRegimesFromEnv(env);
  return { open, scopeNote: ceilingScopeNoteText(open) };
}

/**
 * Sur quelles ventes chaque offre ouvre le calcul du plafond : phrase des pages qui viennent de le
 * présenter à un visiteur (« Comment ça marche », simulateur de frais).
 */
export function ceilingAccessTextFromEnv(env?: EnvSource): string {
  return `Le compte gratuit ouvre ce calcul sur ${FIRST_OPENED_SALE_TEXT}, si la vente est concernée ; l’offre Analyse l’ouvre sur toutes les ventes concernées : ${ceilingTermWithScopeText(openFeeRegimesFromEnv(env))}.`;
}

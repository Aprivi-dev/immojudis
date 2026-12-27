import { PEPITE_LABEL } from "@/lib/pepite-copy";

/**
 * Raisons d'une correspondance d'alerte (`alertMatchesSale`), enregistrées dans les notifications et
 * affichées par le panneau des alertes et l'email. Module sans dépendance lourde : le panneau est
 * chargé par le navigateur.
 */

/** Raison d'une alerte « Pépites seulement » (jamais affichée telle quelle : voir `PEPITE_LABEL`). */
export const PEPITE_ALERT_REASON = "pépite";
/** Raison d'une alerte qui filtre sur le rendement : l'email y joint la source du loyer. */
export const RENT_YIELD_ALERT_REASON = "rendement";
/** Raison d'une alerte qui demande un écart minimal avec le marché. */
export const MARKET_GAP_ALERT_REASON = "écart marché";
/** Raison d'une alerte qui plafonne le prix au m². */
export const PRICE_PER_M2_ALERT_REASON = "prix au m²";
/** Nom de la raison « écart marché » dans les notifications enregistrées avant son renommage. */
const LEGACY_MARKET_GAP_ALERT_REASON = "décote";

/** Raison telle qu'affichée : jamais l'identifiant interne de la pépite, jamais l'ancien nom. */
export function alertReasonLabel(reason: string): string {
  if (reason === PEPITE_ALERT_REASON) return PEPITE_LABEL;
  if (reason === LEGACY_MARKET_GAP_ALERT_REASON) return MARKET_GAP_ALERT_REASON;
  return reason;
}

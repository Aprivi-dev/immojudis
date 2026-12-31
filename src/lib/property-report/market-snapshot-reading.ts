import { asRecord, numberValue } from "@/lib/guards";
import {
  aggregateMedianSentence,
  isAggregateFallbackEstimate,
  isUnservedAggregateFallback,
  NO_MARKET_PRICE_SENTENCE,
  unreliableEstimateReason,
} from "@/lib/market-estimate-display";
import { describeMarketGap } from "@/lib/market-gap";
import { unreliableDeviationCheckpoint, withheldDeviationCheckpoint } from "@/lib/valuation-audit";
import { DEVIATION_CHECKPOINT_LABEL } from "@/lib/valuation-checkpoint-label";
import { savedCheckpointLabel } from "./saved-wording";

/**
 * Ce que le rapport dit, à la place d'un écart et d'une valeur du bien, quand l'estimation n'est pas
 * fiable (`unreliableEstimateReason`).
 */
export function unreliableEstimateNotes(reason: string): { gap: string; value: string } {
  return { gap: `non calculé (${reason})`, value: `non calculée (${reason})` };
}

/** Un objet de l'analyse remplacé seulement s'il y est : un rapport fermé par l'offre n'en gagne pas. */
export function patched(
  analysis: Record<string, unknown>,
  key: string,
  patch: (value: Record<string, unknown>) => Record<string, unknown>,
): Record<string, unknown> {
  const value = analysis[key];
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return { [key]: patch(asRecord(value)) };
}

/** Le contrôle d'écart de l'audit, à sa clé ou, dans un ancien rapport sans clé, à son libellé. */
function isDeviationCheckpoint(checkpoint: Record<string, unknown>): boolean {
  return savedCheckpointLabel(checkpoint) === DEVIATION_CHECKPOINT_LABEL;
}

/**
 * L'analyse d'un rapport enregistré, lue avec l'estimation qu'il a figée (`market_snapshot`), au rendu
 * du PDF et de la page partagée. Un rapport enregistré avant le n° 50 ou avant la règle de fiabilité
 * peut porter un écart en pourcentage, une valeur du bien ou une fourchette tirés d'une estimation non
 * fiable : ils sont retirés ici, sans réécrire le rapport stocké.
 *
 * - Estimation non fiable : ni écart (la raison à sa place), ni valeur du bien, ni pourcentage dans le
 *   contrôle d'écart de l'audit.
 * - Repli sur la médiane DVF agrégée, en plus : ni quartiles, ni bornes de valeur, ni fourchette de
 *   comparables ; la phrase de la médiane (`aggregateMedianSentence`) à leur place. Une médiane qui
 *   ne serait plus retenue aujourd'hui (département, trop peu de ventes : `isUnservedAggregateFallback`)
 *   n'est plus donnée : la phrase sans chiffre à sa place.
 *
 * Le score, la synthèse et les points à risque de l'audit restent ceux du calcul d'origine.
 */
export function analysisForMarketSnapshot(
  analysis: Record<string, unknown>,
  marketSnapshot: unknown,
): Record<string, unknown> {
  const market = asRecord(marketSnapshot);
  // Sans médiane, aucune estimation n'a été figée : rien à retirer.
  if (numberValue(market.medianPricePerM2) == null) return analysis;
  const reason = unreliableEstimateReason(market);
  if (!reason) return analysis;
  const aggregate = isAggregateFallbackEstimate(market);
  const notes = unreliableEstimateNotes(reason);

  return {
    ...analysis,
    ...patched(analysis, "opportunity", (opportunity) => ({
      ...opportunity,
      apparentDiscountPct: null,
      apparentDiscountNote: notes.gap,
      estimatedMarketValue: null,
      estimatedMarketValueNote: notes.value,
      ...(aggregate ? { estimatedMarketLow: null, estimatedMarketHigh: null } : {}),
    })),
    ...patched(analysis, "valuationAudit", (audit) => ({
      ...audit,
      checkpoints: Array.isArray(audit.checkpoints)
        ? audit.checkpoints.map((checkpoint) =>
            isDeviationCheckpoint(asRecord(checkpoint))
              ? unreliableDeviationCheckpoint(reason)
              : checkpoint,
          )
        : audit.checkpoints,
    })),
    ...(aggregate
      ? {
          ...patched(analysis, "valueEstimate", (valueEstimate) => ({
            ...valueEstimate,
            p25PricePerM2: null,
            p75PricePerM2: null,
            ...(isUnservedAggregateFallback(market)
              ? { medianPricePerM2: null, aggregateMedianNote: NO_MARKET_PRICE_SENTENCE }
              : { aggregateMedianNote: aggregateMedianSentence(market) }),
          })),
          ...patched(analysis, "marketComparablesAnalysis", (comparables) => ({
            ...comparables,
            priceRangeLabel: null,
          })),
        }
      : {}),
  };
}

const WITHHELD_GAP_NOTES = (["occupied", "occupancy_unknown"] as const).map((gapWithheld) =>
  describeMarketGap({ discountPct: null, gapWithheld }),
);

/**
 * L'analyse d'un rapport enregistré dont l'écart au marché est volontairement non indiqué (bien occupé
 * ou d'occupation inconnue) : le contrôle d'écart de l'audit dit le même motif, sans pourcentage, et
 * son ancienne action est remplacée aussi dans les actions de l'audit. Le score reste celui enregistré.
 */
export function analysisForWithheldGap(analysis: Record<string, unknown>): Record<string, unknown> {
  const note = asRecord(analysis.opportunity).apparentDiscountNote;
  if (typeof note !== "string" || !WITHHELD_GAP_NOTES.includes(note)) return analysis;
  return {
    ...analysis,
    ...patched(analysis, "valuationAudit", (audit) => {
      const checkpoints = Array.isArray(audit.checkpoints) ? audit.checkpoints.map(asRecord) : [];
      const saved = checkpoints.find(isDeviationCheckpoint);
      if (!saved) return audit;
      const shown = withheldDeviationCheckpoint(saved, note);
      return {
        ...audit,
        checkpoints: checkpoints.map((item) => (item === saved ? shown : item)),
        nextActions: Array.isArray(audit.nextActions)
          ? audit.nextActions.map((action) => (action === saved.action ? shown.action : action))
          : audit.nextActions,
      };
    }),
  };
}

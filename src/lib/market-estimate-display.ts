import { formatNumber, formatPricePerM2 } from "@/lib/format/numbers";
import {
  DVF_STATISTICS_MIN_SALES,
  isDvfFallbackLevel,
  type DvfFallbackLevel,
} from "@/lib/dvf-fallback-scope";
import { passesPublicMarketGapGate } from "@/lib/market-gap-band";
import type { MarketEstimate } from "@/lib/market-server/types";

/**
 * Ce que la fiche peut dire d'une estimation de marché, et avec quels mots.
 *
 * Le montant ponctuel (« Valeur estimée à 230 000 € ») n'est montré que pour une estimation qui passe
 * la porte publique (`passesPublicMarketGapGate`, 6 ou 8 comparables, effectif 5, largeur ≤ 60 %),
 * plus exigeante que `actionable` (4 comparables, effectif 3) ; sinon la fourchette seule.
 */
export function passesPublicEstimateGate(estimate: MarketEstimate): boolean {
  return passesPublicMarketGapGate({
    actionable: estimate.actionable,
    comparableCount: estimate.sampleSize,
    effectiveSampleSize: estimate.effectiveSampleSize,
    intervalMethod: estimate.predictionInterval?.method,
    // Les mêmes montants que la base (`value_p10_eur`, `value_p50_eur`, `value_p90_eur`).
    p10: estimate.estimatedValueLowEur,
    p50: estimate.estimatedValueEur,
    p90: estimate.estimatedValueHighEur,
    radiusM: estimate.radiusM,
    segment: estimate.segment,
    areaKind: estimate.areaKind,
  });
}

/**
 * D'où vient la valeur : « d’après 12 ventes comparables », ou, quand un modèle LightGBM entre dans
 * le mélange, « d’après des ventes comparables et un modèle statistique ». Jamais un effectif décimal.
 */
export function estimateSourceNote(estimate: {
  engineKind?: MarketEstimate["engineKind"];
  sampleSize?: number | null;
}): string {
  if (estimate.engineKind === "hybrid_lightgbm") {
    return "d’après des ventes comparables et un modèle statistique";
  }
  const count = estimate.sampleSize;
  if (count == null || !Number.isInteger(count) || count <= 0) {
    return "d’après des ventes comparables";
  }
  return `d’après ${count} vente${count > 1 ? "s" : ""} comparable${count > 1 ? "s" : ""}`;
}

/**
 * La médiane des ventes comparables, seule à pouvoir se dire « observée ». En mode hybride,
 * `medianPricePerM2` est le p50 du mélange : une estimation calculée avant que la médiane des
 * comparables soit gardée n'en a donc pas (`null`).
 */
export function observedMedianPricePerM2(estimate: MarketEstimate): number | null {
  if (estimate.comparableMedianPricePerM2 != null) return estimate.comparableMedianPricePerM2;
  return estimate.engineKind === "hybrid_lightgbm" ? null : estimate.medianPricePerM2;
}

/** Sans aucun chiffre : trop peu de ventes, ni comparables ni agrégées, pour une médiane qui ait un sens. */
export const NO_MARKET_PRICE_SENTENCE =
  "Trop peu de ventes comparables pour donner un prix de marché.";

/** À la place d'une fourchette, pour un repli sur la médiane DVF agrégée (fiche). */
export const NO_PRICE_RANGE_SENTENCE = "Pas de fourchette : trop peu de ventes comparables";

/**
 * Ce qu'une estimation porte de son origine : une estimation lue en base, ou un instantané de rapport
 * (`market_snapshot`) lu sans schéma, d'où les `unknown`.
 */
type AggregateFallbackClues = {
  comparableMode?: unknown;
  source?: unknown;
  predictionInterval?: unknown;
  marketCell?: unknown;
  geographyLevel?: unknown;
};

/** `marketCell` d'un repli agrégé : `${geographyLevel}:${geographyCode}` (`buildStatisticsMarketEstimate`). */
const AGGREGATE_MARKET_CELL = /^(commune|epci|department):/;

/**
 * Vrai pour un repli sur la médiane DVF agrégée, y compris une estimation calculée avant le n° 50 :
 * son mode (`geographic_aggregate`), sa source, la méthode de son ancien intervalle ou sa cellule de
 * marché (commune, intercommunalité ou département) suffit à la reconnaître.
 */
export function isAggregateFallbackEstimate(
  estimate: AggregateFallbackClues | null | undefined,
): boolean {
  if (!estimate) return false;
  const interval = estimate.predictionInterval;
  return (
    estimate.comparableMode === "geographic_aggregate" ||
    estimate.source === "Statistiques DVF data.gouv" ||
    (typeof interval === "object" &&
      interval !== null &&
      (interval as { method?: unknown }).method === "geographic_aggregate_fallback") ||
    (typeof estimate.marketCell === "string" && AGGREGATE_MARKET_CELL.test(estimate.marketCell))
  );
}

/**
 * L'échelle d'un repli agrégé (son `geographyLevel`, sinon le préfixe de sa cellule de marché), parmi
 * celles qui peuvent porter une médiane (`DvfFallbackLevel`) ; `null` pour une ancienne médiane
 * départementale ou une échelle inconnue.
 */
export function aggregateFallbackGeographyLevel(
  estimate: AggregateFallbackClues,
): DvfFallbackLevel | null {
  const level =
    estimate.geographyLevel ??
    AGGREGATE_MARKET_CELL.exec(
      typeof estimate.marketCell === "string" ? estimate.marketCell : "",
    )?.[1];
  return isDvfFallbackLevel(level) ? level : null;
}

/** L'échelle d'une médiane de repli, après « des ventes » ou « Échelle » ; `null` sans échelle retenue. */
export function aggregateScopeLabel(estimate: AggregateFallbackClues): string | null {
  const level = aggregateFallbackGeographyLevel(estimate);
  if (level === "commune") return "de la commune";
  if (level === "epci") return "de l’intercommunalité";
  return null;
}

type AggregateMedianInput = AggregateFallbackClues & {
  medianPricePerM2?: unknown;
  sampleSize?: unknown;
};

/**
 * Un repli agrégé dont la médiane peut être servie : à la commune ou à l'intercommunalité, avec au
 * moins `DVF_STATISTICS_MIN_SALES` ventes. Une estimation stockée avant cette règle (département,
 * moins de ventes) ne l'est plus.
 */
export function isUnservedAggregateFallback(estimate: AggregateMedianInput): boolean {
  if (!isAggregateFallbackEstimate(estimate)) return false;
  const count = estimate.sampleSize;
  return (
    aggregateFallbackGeographyLevel(estimate) == null ||
    typeof count !== "number" ||
    !(count >= DVF_STATISTICS_MIN_SALES)
  );
}

/**
 * Ce qui se dit d'un repli sur la médiane DVF agrégée (`isAggregateFallbackEstimate`) : la médiane, son
 * échelle et le nombre de ventes qui la fondent, sans fourchette (n° 50). `null` pour une autre
 * estimation, sans médiane, ou pour une médiane qui n'est plus servie (`isUnservedAggregateFallback`).
 */
export function aggregateMedianSentence(estimate: AggregateMedianInput): string | null {
  const median = estimate.medianPricePerM2;
  const scope = aggregateScopeLabel(estimate);
  const count = estimate.sampleSize;
  if (
    !isAggregateFallbackEstimate(estimate) ||
    isUnservedAggregateFallback(estimate) ||
    scope == null ||
    typeof count !== "number" ||
    typeof median !== "number" ||
    !Number.isFinite(median) ||
    !(median > 0)
  ) {
    return null;
  }
  return `Médiane des ventes ${scope} : ${formatPricePerM2(median)} (${formatNumber(count)} vente${count > 1 ? "s" : ""}). Trop peu de ventes comparables pour donner une fourchette.`;
}

/**
 * Une estimation dont on peut tirer une valeur du bien et un écart avec la mise à prix : celle que le
 * moteur juge fiable (`actionable`), jamais un repli agrégé. La règle de la fiche (`buildValuePreview`)
 * et du rapport.
 */
export function isReliableMarketEstimate(
  estimate: (AggregateFallbackClues & { actionable?: unknown }) | null | undefined,
): boolean {
  return estimate?.actionable === true && !isAggregateFallbackEstimate(estimate);
}

/**
 * Pourquoi aucune valeur du bien ni aucun écart n'est tiré d'une estimation, en quelques mots ; `null`
 * pour une estimation fiable ou absente.
 */
export function unreliableEstimateReason(
  estimate: (AggregateFallbackClues & { actionable?: unknown }) | null | undefined,
): string | null {
  if (!estimate || isReliableMarketEstimate(estimate)) return null;
  return isAggregateFallbackEstimate(estimate)
    ? "médiane de repli, pas de ventes comparables"
    : "estimation par ventes comparables non fiable";
}

/**
 * Prédiction d'un modèle de valorisation enregistré : les conditions pour le servir et ses variables. Le
 * service (`hybrid-market-valuation.ts`) et la publication (`scripts/publish-valuation-models.mjs`) passent
 * par ici, donc un lot publié est essayé avec le calcul qui le servira. Le script est lancé par Node seul :
 * les imports de ce module et des siens restent relatifs, avec leur extension (pas d'alias `@/`).
 */
import { asRecord, numberValue } from "./guards.ts";
import { predictLightGbmQuantiles, type LightGbmQuantilePrediction } from "./lightgbm-inference.ts";
import { localMarketFeaturesFromArtifact } from "./local-market-features.ts";
import { VALUATION_MODEL_MIN_COVERAGE_PCT } from "./market-comparable-minimums.ts";

export type ValuationModelInput = {
  surfaceM2: number;
  landSurfaceM2: number | null;
  roomsCount: number | null;
  latitude: number;
  longitude: number;
  comparableSampleSize: number;
  comparableQualityScore: number;
  annualMarketTrendPct: number;
  radiusM: number;
  now?: Date;
};

/** Prix au m² prédits, ou `null` quand le service doit s'en tenir aux comparables. */
export function predictWithValuationModel(
  model: { artifact: unknown; training_metrics: unknown },
  input: ValuationModelInput,
): LightGbmQuantilePrediction | null {
  if (!reachesServedCoverageFloor(servedIntervalCoveragePct(model.training_metrics))) return null;
  const features = valuationFeatures(input, model.artifact);
  return features && predictLightGbmQuantiles(model.artifact, features);
}

/** Couverture mesurée par la porte d'activation, en % ; `null` quand elle manque. */
export function servedIntervalCoveragePct(trainingMetrics: unknown): number | null {
  const comparison = asRecord(asRecord(trainingMetrics).comparison);
  return numberValue(comparison.served_interval_coverage_pct);
}

/**
 * D2 (14/11) : un modèle actif n'est utilisé que si la porte d'activation a mesuré la couverture de
 * son intervalle sur les ventes les plus récentes, mises de côté pendant son entraînement
 * (`training_metrics.comparison`, écrit par `published_training_metrics` de
 * `valuation_training.py`), et qu'elle atteint le plancher de mise
 * en service (`VALUATION_MODEL_MIN_COVERAGE_PCT`, recopié de `valuation_activation_gate.py`). Un
 * modèle activé sans cette mesure (comme les deux `lgbm-cqr-20260713` activés le 27/07/2026, avant
 * la porte) ou remis en service à la main sous le plancher n'est pas utilisé : l'estimation est
 * celle des comparables seuls. C'est ce que dit la page méthode. L'écran d'administration
 * (`valuation-admin.ts`) applique la même fonction.
 */
export function reachesServedCoverageFloor(coverage: number | null): boolean {
  return coverage !== null && coverage >= VALUATION_MODEL_MIN_COVERAGE_PCT;
}

/**
 * Variables du modèle. Les trois variables de marché local viennent de l'export `localMarket` de
 * l'artefact (`local-market-features.ts`), c'est-à-dire du même calcul qu'à l'entraînement : un
 * modèle n'est jamais alimenté avec des variables locales construites autrement que celles sur
 * lesquelles il a appris. Un artefact sans cet export (antérieur à la porte d'activation, D2 du
 * 14/11), ou avec un export d'un format inconnu ou mal formé, fait renoncer au modèle (`null`) :
 * l'estimation reste alors celle des comparables.
 */
function valuationFeatures(
  input: ValuationModelInput,
  artifact: unknown,
): Record<string, number | null> | null {
  const now = input.now ?? new Date();
  const monthAngle = (2 * Math.PI * now.getUTCMonth()) / 12;
  const local = localMarketFeaturesFromArtifact(artifact, input.latitude, input.longitude);
  if (!local) return null;
  return {
    surface_m2: input.surfaceM2,
    log_surface_m2: Math.log(input.surfaceM2),
    land_surface_m2: input.landSurfaceM2,
    log_land_surface_m2: input.landSurfaceM2 ? Math.log(input.landSurfaceM2) : null,
    rooms_count: input.roomsCount,
    latitude: input.latitude,
    longitude: input.longitude,
    sale_year: now.getUTCFullYear(),
    sale_month_sin: Math.sin(monthAngle),
    sale_month_cos: Math.cos(monthAngle),
    ...local,
    local_sample_size: input.comparableSampleSize,
    local_quality_score: input.comparableQualityScore,
    annual_market_trend_pct: input.annualMarketTrendPct,
    radius_m: input.radiusM,
  };
}

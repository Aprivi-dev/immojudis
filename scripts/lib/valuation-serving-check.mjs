/**
 * Un lot publié doit être un lot que le service utilise : `predictWithValuationModel` rend `null` sans
 * couverture mesurée par la porte, sans export du marché local ou avec un artefact illisible, et l'estimation
 * retomberait alors sans bruit sur les comparables. L'essai ne porte que sur un bien : tous les nœuds des
 * arbres sont relus en plus.
 */
import { everyTreeNodeIsReadable } from "../../src/lib/lightgbm-inference.ts";
import { predictWithValuationModel } from "../../src/lib/valuation-model-prediction.ts";

/** Lève une erreur si le service ignorerait ce modèle. */
export function assertServableModel({ segment, version, artifact, training_metrics }) {
  if (!predictWithValuationModel({ artifact, training_metrics }, smokeInput(segment))) {
    throw new Error(
      `[valuation-models] The service would not use ${segment}/${version}: missing gate coverage (metrics.comparison), missing localMarket export, or failed inference.`,
    );
  }
  if (!everyTreeNodeIsReadable(artifact)) {
    throw new Error(
      `[valuation-models] The service could not use ${segment}/${version} for every property: a tree has an unreadable node.`,
    );
  }
}

function smokeInput(segment) {
  const house = segment === "house";
  return {
    surfaceM2: house ? 110 : 55,
    landSurfaceM2: house ? 420 : null,
    roomsCount: house ? 5 : 3,
    latitude: 48.8566,
    longitude: 2.3522,
    comparableSampleSize: 20,
    comparableQualityScore: 70,
    annualMarketTrendPct: 0,
    radiusM: 1_000,
  };
}

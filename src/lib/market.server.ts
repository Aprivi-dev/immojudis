import "server-only";
import { z } from "zod";
import {
  analyzeMarketCandidates,
  comparableRadiiM,
  resolveMarketPropertySegment,
  type MarketPropertySegment,
} from "@/lib/market-estimation-engine";
import { applyActiveHybridModel } from "@/lib/hybrid-market-valuation";
import {
  getDvfMarketStatisticsFallback,
  type DvfMarketStatisticsFallback,
} from "@/lib/dvf-market-statistics";
import {
  aggregateFallbackGeographyLevel,
  isAggregateFallbackEstimate,
} from "@/lib/market-estimate-display";
import { recordValuationEstimate } from "@/lib/valuation-model-registry";
import { fetchCadastreSurfaceAtPoint, isOnlyParcelOfCommune } from "@/lib/market-cadastre";
import type { BuildEstimateInput, MarketContext, MarketEstimate } from "@/lib/market-server/types";
import {
  failedMarketContext,
  MarketEstimateError,
  isTransientMarketEstimateFailure,
  type MarketEstimateErrorCode,
} from "@/lib/market-server/errors";
import {
  COMPARABLE_PERIOD_YEARS,
  inputSchema,
  MIN_BUILT_SURFACE,
  URBAN_POPULATION_THRESHOLD,
} from "@/lib/market-server/constants";
import { missingYearsWarning } from "@/lib/market-server/missing-years";
import { positiveInteger, positiveNumber } from "@/lib/market-server/numbers";
import {
  fetchCommune,
  officialDvfCommuneCode,
  resolveMarketLocation,
} from "@/lib/market-server/sources";
import { partialRightsEstimateReason } from "@/lib/partial-rights";
import { isSaleInCommune } from "@/lib/same-commune";
import { provenHistory, soldParcels } from "@/lib/market-server/proven-parcels";
import { analyzeAtRadius } from "@/lib/market-server/radius-analysis";
import { shouldWidenRadius } from "@/lib/market-server/radius-widening";
import { buildParkingEstimate, isParkingProperty } from "@/lib/market-server/parking";
import { salesSamplePeriod } from "@/lib/market-server/sample-period";

export type {
  MarketEstimate,
  MarketContext,
  MarketEstimateErrorCode,
} from "@/lib/market-server/types";

async function buildEstimate(input: BuildEstimateInput): Promise<MarketEstimate> {
  const { lat, lng } = input;
  if (isParkingProperty(input.propertyType)) return buildParkingEstimate(input);

  const resolvedSegment = resolveMarketPropertySegment({
    propertyType: input.propertyType,
    surfaceKind: input.surfaceKind,
    surfaceScope: input.surfaceScope,
  });
  if (resolvedSegment === "unsupported") {
    throw new MarketEstimateError(
      "UNSUPPORTED_SEGMENT",
      "segment de bien non pris en charge par l'estimation résidentielle",
    );
  }
  const segment = resolvedSegment;
  const subjectBuiltSurface =
    segment === "land" ? null : positiveNumber(input.surfaceM2, MIN_BUILT_SURFACE);
  let subjectLandSurface =
    positiveNumber(input.landSurfaceM2, 1) ??
    (segment === "land" && input.surfaceKind === "land"
      ? positiveNumber(input.surfaceM2, 1)
      : null);
  if (segment === "land" && !subjectLandSurface) {
    const cadastre = await fetchCadastreSurfaceAtPoint(lat, lng);
    if (cadastre) {
      subjectLandSurface = cadastre.surfaceM2;
      input.surfaceEstimated = true;
      input.surfaceAssumption = `surface cadastrale de la parcelle retenue (${Math.round(cadastre.surfaceM2)} m²), emprise exacte vendue à confirmer`;
      input.surfaceUncertaintyPct = Math.max(input.surfaceUncertaintyPct ?? 0, 35);
    }
  }
  if ((segment === "land" && !subjectLandSurface) || (segment !== "land" && !subjectBuiltSurface)) {
    throw new MarketEstimateError(
      "MISSING_SURFACE",
      "surface compatible manquante pour le segment de bien",
    );
  }
  const subjectSurface = segment === "land" ? subjectLandSurface : subjectBuiltSurface;
  const commune = await fetchCommune(lat, lng);
  const detailedCommune = commune
    ? { ...commune, code: officialDvfCommuneCode(commune.code, input.postalCode) }
    : null;
  const sold = soldParcels(input.cadastralReferences, {
    // La commune du point ne vaut pour une référence écrite que si l'annonce nomme la même.
    communeCode:
      commune &&
      isSaleInCommune(
        { city: input.city ?? null, postal_code: input.postalCode ?? null },
        commune.nom,
      )
        ? commune.code
        : null,
    officialCommuneCode: (code) => officialDvfCommuneCode(code, input.postalCode),
  });
  const areaKind: "urban" | "rural" =
    commune && commune.population >= URBAN_POPULATION_THRESHOLD ? "urban" : "rural";

  const radii = input.radiusOverride ? [input.radiusOverride] : comparableRadiiM(segment, areaKind);
  let analysis = await analyzeAtRadius(lat, lng, radii[0], segment, detailedCommune, sold);
  let engineResult = analyzeMarketCandidates({
    segment,
    subjectBuiltSurfaceM2: subjectBuiltSurface,
    subjectLandSurfaceM2: subjectLandSurface,
    subjectLatitude: lat,
    subjectLongitude: lng,
    candidates: analysis.candidates,
  });
  let radiusM = radii[0];
  // Élargissement du rayon : jusqu'à une estimation exploitable, puis tant qu'elle reste sous
  // l'effectif exigé par la porte publique et que le rayon suivant reste admis par elle.
  for (let i = 1; i < radii.length; i += 1) {
    if (
      engineResult &&
      !shouldWidenRadius({
        actionable: engineResult.actionable,
        sampleSize: engineResult.sampleSize,
        nextRadiusM: radii[i],
        segment,
        areaKind,
      })
    ) {
      break;
    }
    const wideAnalysis = await analyzeAtRadius(lat, lng, radii[i], segment, detailedCommune, sold);
    const wideResult = analyzeMarketCandidates({
      segment,
      subjectBuiltSurfaceM2: subjectBuiltSurface,
      subjectLandSurfaceM2: subjectLandSurface,
      subjectLatitude: lat,
      subjectLongitude: lng,
      candidates: wideAnalysis.candidates,
    });
    // Une estimation déjà exploitable n'est remplacée que par une estimation exploitable plus
    // fournie : un rayon plus large ne doit ni la défaire (dispersion trop forte) ni afficher un
    // rayon plus large sans ajouter de comparable.
    if (
      engineResult?.actionable &&
      !(wideResult?.actionable && wideResult.sampleSize > engineResult.sampleSize)
    ) {
      continue;
    }
    analysis = wideAnalysis;
    engineResult = wideResult;
    radiusM = radii[i];
  }
  if ((!engineResult || !engineResult.actionable) && commune && subjectSurface) {
    const statisticsFallback = await getDvfMarketStatisticsFallback({
      location: { code: commune.code, name: commune.nom },
      segment,
      surfaceEstimated: input.surfaceEstimated,
    });
    if (statisticsFallback) {
      return buildStatisticsMarketEstimate({
        fallback: statisticsFallback,
        segment,
        subjectSurface,
        subjectLandSurface,
        subjectSurfaceEstimated: input.surfaceEstimated,
        subjectSurfaceAssumption: input.surfaceAssumption,
        subjectSurfaceUncertaintyPct: input.surfaceUncertaintyPct,
        locationSource: input.locationSource,
        locationApproximate: input.locationApproximate,
        commune: commune.nom,
        radiusM,
        areaKind,
        pricePerM2Ref: input.pricePerM2Ref,
      });
    }
  }
  const radiusWidened = !input.radiusOverride && radiusM > radii[0];
  const history = await provenHistory(analysis.addressMutations, sold, isOnlyParcelOfCommune);
  const addressHistory = history.sales.sort((a, b) => b.date.localeCompare(a.date)).slice(0, 5);
  const recentTransactions = (engineResult?.comparables ?? []).slice(0, 8).map((candidate) => ({
    date: candidate.date,
    pricePerM2: Math.round(candidate.pricePerM2),
    surface: Math.round(candidate.primarySurfaceM2),
    landSurface: candidate.landSurfaceM2 == null ? null : Math.round(candidate.landSurfaceM2),
    totalPrice: Math.round(candidate.totalPrice),
    type: candidate.propertyType,
    distanceM: candidate.distanceM,
    score: candidate.score,
    adjustedPricePerM2: candidate.adjustedPricePerM2,
    timeAdjustmentFactor: candidate.timeAdjustmentFactor,
    marketCell: candidate.marketCell,
  }));
  let median = engineResult?.medianPricePerM2 ?? null;
  let p10 = engineResult?.p10PricePerM2 ?? null;
  const p25 = engineResult?.p25PricePerM2 ?? null;
  const p75 = engineResult?.p75PricePerM2 ?? null;
  let p90 = engineResult?.p90PricePerM2 ?? null;
  const actionable = Boolean(
    engineResult?.actionable &&
    analysis.collectionComplete &&
    !input.surfaceEstimated &&
    !input.locationApproximate,
  );
  const quality = assessEngineQuality({
    engineResult,
    actionable,
    collectionComplete: analysis.collectionComplete,
    radiusM,
  });
  if (radiusWidened) quality.qualityWarnings.unshift(`rayon élargi à ${radiusM} m`);
  if (analysis.missingYears.length) {
    quality.qualityWarnings.unshift(missingYearsWarning(analysis.missingYears));
  }
  if (input.surfaceEstimated) {
    quality.qualityWarnings.unshift(
      input.surfaceAssumption ?? "surface du bien estimée à partir de ses caractéristiques",
    );
  }
  if (input.locationSource === "geocoded") {
    quality.qualityWarnings.unshift(
      input.locationApproximate
        ? "localisation communale approximative déduite de l’adresse"
        : "coordonnées déduites de l’adresse publiée",
    );
  }

  let engineKind: "comparable_ensemble" | "hybrid_lightgbm" = "comparable_ensemble";
  let modelVersionId: string | null = null;
  let modelVersion: string | null = null;
  let predictionInterval: MarketEstimate["predictionInterval"] = engineResult?.predictionInterval;
  let modelDiagnostics: MarketEstimate["modelDiagnostics"] = null;
  if (engineResult && median && p10 && p90) {
    const hybrid = await applyActiveHybridModel({
      segment,
      surfaceM2: segment === "land" ? (subjectLandSurface ?? 0) : (subjectBuiltSurface ?? 0),
      landSurfaceM2: subjectLandSurface,
      roomsCount: positiveInteger(input.roomsCount),
      latitude: lat,
      longitude: lng,
      comparableMedianPricePerM2: median,
      comparableP10PricePerM2: p10,
      comparableP90PricePerM2: p90,
      comparableSampleSize: engineResult.sampleSize,
      comparableQualityScore: quality.qualityScore,
      annualMarketTrendPct: engineResult.annualMarketTrendPct,
      radiusM,
    });
    if (hybrid) {
      engineKind = "hybrid_lightgbm";
      modelVersionId = hybrid.modelVersionId;
      modelVersion = hybrid.modelVersion;
      median = hybrid.p50PricePerM2;
      p10 = hybrid.p10PricePerM2;
      p90 = hybrid.p90PricePerM2;
      // Pas de `coverageTarget` : la couverture du mélange modèle + comparables n'est pas mesurée (n° 21).
      predictionInterval = {
        method: `hybrid_${hybrid.calibrationMethod}`,
        p10PricePerM2: p10,
        p50PricePerM2: median,
        p90PricePerM2: p90,
        conformalExpansionPct: Math.round((p90 / median - 1) * 1_000) / 10,
      };
      modelDiagnostics = {
        modelWeight: hybrid.modelWeight,
        rawP10PricePerM2: hybrid.rawModelPrediction.p10PricePerM2,
        rawP50PricePerM2: hybrid.rawModelPrediction.p50PricePerM2,
        rawP90PricePerM2: hybrid.rawModelPrediction.p90PricePerM2,
      };
    }
  }

  const deviationPct =
    input.pricePerM2Ref != null && input.pricePerM2Ref > 0 && median
      ? ((input.pricePerM2Ref - median) / median) * 100
      : null;
  const estimatedValueEur = median && subjectSurface ? Math.round(median * subjectSurface) : null;
  let estimatedValueLowEur = p10 && subjectSurface ? p10 * subjectSurface : null;
  let estimatedValueHighEur = p90 && subjectSurface ? p90 * subjectSurface : null;
  if (!actionable && estimatedValueEur) {
    const uncertainty = Math.max(0.28, (input.surfaceUncertaintyPct ?? 0) / 100);
    estimatedValueLowEur = Math.min(
      estimatedValueLowEur ?? Infinity,
      estimatedValueEur * (1 - uncertainty),
    );
    estimatedValueHighEur = Math.max(
      estimatedValueHighEur ?? 0,
      estimatedValueEur * (1 + uncertainty),
    );
  }

  return {
    source: analysis.source,
    engineVersion: "v3",
    engineKind,
    modelVersionId,
    modelVersion,
    segment,
    surfaceBasis: segment === "land" ? "land" : "built",
    estimationLevel: actionable ? "reliable" : "indicative",
    subjectSurfaceM2: subjectSurface,
    subjectSurfaceEstimated: input.surfaceEstimated,
    subjectSurfaceAssumption: input.surfaceAssumption,
    subjectSurfaceUncertaintyPct: input.surfaceUncertaintyPct,
    locationSource: input.locationSource,
    locationApproximate: input.locationApproximate,
    estimatedValueEur,
    estimatedValueLowEur:
      estimatedValueLowEur == null ? null : Math.round(estimatedValueLowEur / 1_000) * 1_000,
    estimatedValueHighEur:
      estimatedValueHighEur == null ? null : Math.round(estimatedValueHighEur / 1_000) * 1_000,
    actionable,
    collectionComplete: analysis.collectionComplete,
    missingYears: analysis.missingYears,
    radiusM,
    yearsBack: COMPARABLE_PERIOD_YEARS,
    areaKind,
    commune: commune?.nom ?? null,
    sampleSize: engineResult?.sampleSize ?? 0,
    samplePeriod: salesSamplePeriod((engineResult?.comparables ?? []).map((item) => item.date)),
    effectiveSampleSize: engineResult?.effectiveSampleSize ?? 0,
    parcelSampleSize: analysis.candidates.length,
    totalNearbySampleSize: analysis.totalNearby,
    outliersRemoved: engineResult?.outliersRemoved ?? 0,
    ...quality,
    comparableMode: engineResult?.mode ?? "same_type_expanded",
    surfaceMinM2: engineResult?.primarySurfaceMinM2 ?? null,
    surfaceMaxM2: engineResult?.primarySurfaceMaxM2 ?? null,
    landSurfaceMinM2: engineResult?.landSurfaceMinM2 ?? null,
    landSurfaceMaxM2: engineResult?.landSurfaceMaxM2 ?? null,
    medianPricePerM2: median,
    // Le mélange hybride remplace `median` : la médiane des comparables reste pour l'affichage.
    comparableMedianPricePerM2: engineResult?.medianPricePerM2 ?? null,
    p10PricePerM2: p10,
    p25PricePerM2: p25,
    p75PricePerM2: p75,
    observedP25PricePerM2: engineResult?.observedP25PricePerM2 ?? null,
    observedP75PricePerM2: engineResult?.observedP75PricePerM2 ?? null,
    p90PricePerM2: p90,
    minPricePerM2: engineResult?.minPricePerM2 ?? null,
    maxPricePerM2: engineResult?.maxPricePerM2 ?? null,
    deviationPct,
    annualMarketTrendPct: engineResult?.annualMarketTrendPct ?? 0,
    marketCell: engineResult?.marketCell ?? null,
    predictionInterval,
    modelDiagnostics,
    addressHistoryProven: history.proven,
    addressHistory,
    recentTransactions,
  };
}

/**
 * Les champs de fourchette d'une estimation, tous vides : ceux du repli sur la médiane DVF agrégée,
 * dont la source ne donne aucune dispersion (n° 50). Ni bornes de valeur, ni quantiles, ni extrêmes,
 * ni intervalle de prédiction : aucune marge fixe n'est appliquée autour de la médiane.
 */
const NO_PRICE_RANGE = {
  estimatedValueLowEur: null,
  estimatedValueHighEur: null,
  p10PricePerM2: null,
  p25PricePerM2: null,
  p75PricePerM2: null,
  p90PricePerM2: null,
  observedP25PricePerM2: null,
  observedP75PricePerM2: null,
  minPricePerM2: null,
  maxPricePerM2: null,
  predictionInterval: undefined,
} satisfies Partial<MarketEstimate>;

/**
 * Une estimation de repli agrégé (`isAggregateFallbackEstimate`) sans sa fourchette, et lue comme
 * telle (`geographic_aggregate`, avec son échelle). Celles calculées avant le n° 50 et encore stockées
 * portent une marge fixe autour de la médiane (24 à 65 %) : la lecture la retire, en attendant leur
 * recalcul hebdomadaire. Une ancienne ligne départementale garde une échelle vide : sa médiane n'est
 * plus servie (`isUnservedAggregateFallback`).
 */
export function withoutAggregateFallbackRange(estimate: MarketEstimate): MarketEstimate {
  if (!isAggregateFallbackEstimate(estimate)) return estimate;
  return {
    ...estimate,
    ...NO_PRICE_RANGE,
    comparableMode: "geographic_aggregate",
    geographyLevel: aggregateFallbackGeographyLevel(estimate),
  };
}

function buildStatisticsMarketEstimate(input: {
  fallback: DvfMarketStatisticsFallback;
  segment: Exclude<MarketPropertySegment, "unsupported">;
  subjectSurface: number;
  subjectLandSurface: number | null;
  subjectSurfaceEstimated: boolean;
  subjectSurfaceAssumption: string | null;
  subjectSurfaceUncertaintyPct: number | null;
  locationSource: "provided" | "geocoded";
  locationApproximate: boolean;
  commune: string;
  radiusM: number;
  areaKind: "urban" | "rural";
  pricePerM2Ref: number | null | undefined;
}): MarketEstimate {
  const median = input.fallback.medianPricePerM2;
  const estimatedValueEur = Math.round((median * input.subjectSurface) / 1_000) * 1_000;
  const qualityWarnings = [...input.fallback.qualityWarnings];
  if (input.subjectSurfaceEstimated && input.subjectSurfaceAssumption) {
    qualityWarnings.unshift(input.subjectSurfaceAssumption);
  }
  if (input.locationSource === "geocoded") {
    qualityWarnings.unshift(
      input.locationApproximate
        ? "localisation communale approximative déduite de l’adresse"
        : "coordonnées déduites de l’adresse publiée",
    );
  }
  const deviationPct =
    input.pricePerM2Ref != null && input.pricePerM2Ref > 0
      ? ((input.pricePerM2Ref - median) / median) * 100
      : null;

  return {
    source: "Statistiques DVF data.gouv",
    sourceUrl: input.fallback.sourceUrl,
    sourceUpdatedAt: input.fallback.sourceUpdatedAt,
    engineVersion: "v3",
    engineKind: "comparable_ensemble",
    modelVersionId: null,
    modelVersion: null,
    segment: input.segment,
    surfaceBasis: input.segment === "land" ? "land" : "built",
    estimationLevel: "indicative",
    subjectSurfaceM2: input.subjectSurface,
    subjectSurfaceEstimated: input.subjectSurfaceEstimated,
    subjectSurfaceAssumption: input.subjectSurfaceAssumption,
    subjectSurfaceUncertaintyPct: input.subjectSurfaceUncertaintyPct,
    locationSource: input.locationSource,
    locationApproximate: input.locationApproximate,
    estimatedValueEur,
    actionable: false,
    collectionComplete: true,
    missingYears: [],
    radiusM: input.radiusM,
    yearsBack: COMPARABLE_PERIOD_YEARS,
    areaKind: input.areaKind,
    commune: input.commune,
    sampleSize: input.fallback.salesCount,
    effectiveSampleSize: input.fallback.salesCount,
    parcelSampleSize: 0,
    totalNearbySampleSize: 0,
    outliersRemoved: 0,
    qualityScore: input.fallback.qualityScore,
    qualityLabel: "fragile",
    qualityWarnings,
    comparableMode: "geographic_aggregate",
    geographyLevel: input.fallback.geographyLevel,
    geographyCode: input.fallback.geographyCode,
    surfaceMinM2: null,
    surfaceMaxM2: null,
    landSurfaceMinM2: input.segment === "land" ? input.subjectLandSurface : null,
    landSurfaceMaxM2: input.segment === "land" ? input.subjectLandSurface : null,
    medianPricePerM2: median,
    ...NO_PRICE_RANGE,
    deviationPct,
    annualMarketTrendPct: 0,
    marketCell: `${input.fallback.geographyLevel}:${input.fallback.geographyCode}`,
    modelDiagnostics: null,
    addressHistory: [],
    recentTransactions: [],
  };
}

function assessEngineQuality({
  engineResult,
  actionable,
  collectionComplete,
  radiusM,
}: {
  engineResult: ReturnType<typeof analyzeMarketCandidates>;
  actionable: boolean;
  collectionComplete: boolean;
  radiusM: number;
}): Pick<MarketEstimate, "qualityScore" | "qualityLabel" | "qualityWarnings"> {
  if (!engineResult) {
    return {
      qualityScore: 0,
      qualityLabel: "fragile",
      qualityWarnings: ["aucune vente du même segment exploitable"],
    };
  }
  const averageScore =
    engineResult.comparables.reduce((sum, comparable) => sum + comparable.score, 0) /
    Math.max(1, engineResult.comparables.length);
  let qualityScore = 20 + Math.min(35, engineResult.effectiveSampleSize * 6) + averageScore * 0.35;
  if (engineResult.mode === "surface_land_matched") qualityScore += 8;
  if (engineResult.mode === "same_type_expanded") qualityScore -= 15;
  if (radiusM > 1_000) qualityScore -= 8;
  if (!collectionComplete) qualityScore -= 25;
  if (!actionable) qualityScore = Math.min(qualityScore, 54);
  qualityScore = Math.max(0, Math.min(100, Math.round(qualityScore)));
  return {
    qualityScore,
    qualityLabel: qualityScore >= 78 ? "forte" : qualityScore >= 58 ? "correcte" : "fragile",
    qualityWarnings: [...engineResult.warnings],
  };
}

export async function getMarketEstimate(
  input: unknown,
  audit?: { userId: string | null; auctionSaleId?: string | null },
): Promise<MarketContext> {
  const startedAt = Date.now();

  try {
    const data = inputSchema.parse(input);
    if (data.partialRights?.length) {
      throw new MarketEstimateError(
        "PARTIAL_RIGHTS",
        partialRightsEstimateReason(data.partialRights),
      );
    }
    const location = await resolveMarketLocation({
      lat: data.lat,
      lng: data.lng,
      address: data.address,
      city: data.city,
      postalCode: data.postalCode,
    });
    const estimate = await buildEstimate({
      lat: location.lat,
      lng: location.lng,
      locationSource: location.source,
      locationApproximate: location.approximate,
      radiusOverride: data.radiusM ?? null,
      city: data.city,
      postalCode: data.postalCode,
      cadastralReferences: data.cadastralReferences ?? [],
      propertyType: data.propertyType,
      surfaceKind: data.surfaceKind,
      surfaceScope: data.surfaceScope,
      surfaceM2: data.surfaceM2,
      landSurfaceM2: data.landSurfaceM2,
      roomsCount: data.roomsCount,
      surfaceEstimated: data.surfaceEstimated ?? false,
      surfaceAssumption: data.surfaceAssumption ?? null,
      surfaceUncertaintyPct: data.surfaceUncertaintyPct ?? null,
      pricePerM2Ref: data.pricePerM2Ref,
    });

    const context = {
      ok: true,
      error: null,
      estimate,
      status: "ready",
      code: null,
      retryAfterSeconds: null,
      computedAt: new Date().toISOString(),
    } satisfies MarketContext;
    if (audit) {
      await recordValuationEstimate({
        userId: audit.userId,
        auctionSaleId: audit.auctionSaleId ?? data.saleId ?? null,
        modelVersionId: estimate.modelVersionId ?? null,
        engineVersion: estimate.engineVersion ?? "v3",
        engineKind: estimate.engineKind ?? "comparable_ensemble",
        segment: estimate.segment!,
        marketCell: estimate.marketCell ?? null,
        requestInput: data as Record<string, unknown>,
        result: estimate as Record<string, unknown>,
        valueP10Eur: estimate.estimatedValueLowEur ?? null,
        valueP50Eur: estimate.estimatedValueEur ?? null,
        valueP90Eur: estimate.estimatedValueHighEur ?? null,
        confidenceScore: estimate.qualityScore,
        comparableCount: estimate.sampleSize,
        actionable: estimate.actionable === true,
        latencyMs: Date.now() - startedAt,
      });
    }
    return context;
  } catch (err) {
    const message = err instanceof Error ? err.message : "erreur inconnue";
    const code = marketEstimateErrorCode(err);
    logMarketEstimateFailure(code, message, err);
    return failedMarketContext(code, message);
  }
}

/**
 * Expected business outcomes (unsupported segment, missing surface, address
 * that cannot be geocoded, no comparable sale) are information, not incidents:
 * only real outages and unexpected errors are logged as errors.
 */
export function logMarketEstimateFailure(
  code: MarketEstimateErrorCode,
  message: string,
  error: unknown,
): void {
  if (isTransientMarketEstimateFailure(code)) {
    console.error("DVF fetch failed", error);
    return;
  }
  console.info(JSON.stringify({ scope: "market-estimate", level: "info", code, message }));
}

/** Le code d'un échec : celui d'une `MarketEstimateError`, `INVALID_INPUT` pour une entrée refusée, sinon une panne. */
export function marketEstimateErrorCode(error: unknown): MarketEstimateErrorCode {
  if (error instanceof z.ZodError) return "INVALID_INPUT";
  if (error instanceof MarketEstimateError) return error.code;
  return "INTERNAL_ERROR";
}

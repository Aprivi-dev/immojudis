import { collectSaleDocuments } from "@/lib/sale-documents";
import { saleTimeZone } from "@/lib/sale-timezone";
import { isDroppedSlot, saleDateIsStale, saleSession, saleWindow } from "@/lib/sale-window";
import { buildActiveComparablesAnalysis } from "@/lib/active-comparables-analysis";
import { buildAudienceReadinessAnalysis } from "@/lib/audience-readiness-analysis";
import { buildAuctionCostAnalysis, saleGuarantee } from "@/lib/auction-cost-analysis";
import { buildCadastralAnalysis, type StructuredCadastralParcel } from "@/lib/cadastre-analysis";
import { buildDemographicAnalysis } from "@/lib/demographic-analysis";
import { buildDpeAnalysis } from "@/lib/dpe-analysis";
import { extractDpe, type DpeClass, type StructuredDpeDiagnostic } from "@/lib/dpe";
import { propertyTypeLabel } from "@/lib/format";
import { type EnvironmentalContext } from "@/lib/environmental-context";
import { estimateSaleGrossYieldPct, pricePerM2 } from "@/lib/geo";
import { buildLegalAttentionAnalysis } from "@/lib/legal-attention-analysis";
import type { MarketEstimate } from "@/lib/market.server";
import { describeMarketGap, resolveMarketGap } from "@/lib/market-gap";
import {
  aggregateMedianSentence,
  isReliableMarketEstimate,
  unreliableEstimateReason,
} from "@/lib/market-estimate-display";
import { unreliableEstimateNotes } from "./market-snapshot-reading";
import { withoutCeilingInstructions } from "./no-ceiling-wording";
import { marketGapWithheldReason } from "@/lib/market-gap-band";
import { buildMarketComparablesAnalysis } from "@/lib/market-comparables-analysis";
import { buildNearbyServicesAnalysis } from "@/lib/nearby-services";
import { buildNeighborhoodAnalysis } from "@/lib/neighborhood-analysis";
import { buildOccupancyAnalysis } from "@/lib/occupation-analysis";
import { buildRenovationAnalysis } from "@/lib/renovation-analysis";
import { getSaleProcedure } from "@/lib/sale-procedure";
import { cleanSaleTitle } from "@/lib/sale-title";
import { PARTIAL_RIGHTS_MENTION } from "@/lib/partial-rights";
import { getStoredSaleMarketContext } from "@/lib/sale-market-estimates";
import { computeRentabilityScore, UNKNOWN_FEES_REASON } from "@/lib/profitability";
import {
  isRentApplicable,
  rentalYieldWithheldReason,
  type RentReference,
} from "@/lib/rent-reference";
import { isAnilRentReference } from "@/lib/rent-source-notice";
import { buildCeilingSnapshot } from "./ceiling-snapshot";
import { buildReportTraceability } from "@/lib/source-traceability";
import { buildStreetFacadeAnalysis } from "@/lib/street-facade-analysis";
import { getSaleSurface, storedSurfaceLabel, type SaleSurface } from "@/lib/surface";
import {
  buildUrbanPlanningAnalysis,
  type StructuredUrbanPlanningSignal,
} from "@/lib/urban-planning-analysis";
import { buildValuationAudit } from "@/lib/valuation-audit";
import { type ValuationBacktestResult } from "@/lib/valuation-backtest";
import type { AuctionSale } from "@/lib/types";
import {
  featureOpenFor,
  gateMarketComparablesAnalysis,
  lockedActiveComparablesAnalysis,
  lockedNeighborhoodAnalysis,
  lockedStreetFacadeAnalysis,
  lockedUrbanPlanningAnalysis,
  planForSaleDoor,
  unlockedSaleProjection,
} from "./entitlements";
import { withoutNamesToldByFields } from "./snapshot-redaction";
import { occupancyWithoutRiskQuotes, withoutHouseholdQuotes } from "./household-quotes";
import type { ActiveComparableSales } from "../property-reports";
import type { SaleFeatureDoor } from "@/lib/entitlements.server";
import type { FeatureKey, PlanEntitlements } from "@/lib/plans";
import { listingAddress } from "../sale-listing";
import {
  normalizeRisks,
  normalizeScoreFactors,
  opportunityScoreLabel,
  opportunitySummary,
  positiveNumber,
  roundPercent,
  roundedNumber,
} from "./serialization";
/** L'estimation stockée de la vente ; `partialRights` : l'annonce mentionne un droit partiel, il n'y en a pas. */
export async function buildMarketSnapshot(
  sale: AuctionSale,
): Promise<{ marketEstimate: MarketEstimate | null; partialRights: boolean }> {
  const { estimate, code } = await getStoredSaleMarketContext(sale.id);
  return { marketEstimate: estimate, partialRights: code === "PARTIAL_RIGHTS" };
}

export function buildOpportunityAnalysis({
  sale,
  surfaceM2,
  surfaceKind,
  marketEstimate,
  marketRefusal = null,
  ceilingSnapshot,
  rentReference: givenRentReference = null,
}: {
  sale: AuctionSale;
  surfaceM2: number | null;
  /** Nature de la surface (`getSaleSurface(sale).kind`) : une surface estimée ne donne pas de prix au m². */
  surfaceKind: SaleSurface["kind"];
  marketEstimate: MarketEstimate | null;
  /** Pourquoi la vente n'est pas estimée (droit partiel), quand elle ne le sera pas. */
  marketRefusal?: string | null;
  ceilingSnapshot: ReturnType<typeof buildCeilingSnapshot>;
  /** Référence de loyer de la vente (carte ANIL à la commune) ; absente, repli départemental. */
  rentReference?: RentReference | null;
}) {
  // Un bien qui n'est pas un logement n'a aucune référence de loyer.
  const rentApplicable = isRentApplicable(sale);
  // `null` : frais inconnus pour ce type de vente, donc ni coût complet ni rendement.
  const acquisition = ceilingSnapshot.acquisition;
  const yieldWithheld = !acquisition
    ? UNKNOWN_FEES_REASON
    : rentApplicable
      ? (marketRefusal ?? rentalYieldWithheldReason(sale))
      : null;
  const rentReference = rentApplicable && !yieldWithheld ? givenRentReference : null;
  const startingPrice = positiveNumber(sale.starting_price_eur);
  const surface = positiveNumber(surfaceM2);
  const startingPricePerM2 = roundedNumber(pricePerM2(startingPrice, surface, surfaceKind));
  const medianPricePerM2 = positiveNumber(marketEstimate?.medianPricePerM2);
  const p25PricePerM2 = positiveNumber(marketEstimate?.p25PricePerM2);
  const p75PricePerM2 = positiveNumber(marketEstimate?.p75PricePerM2);
  // Même règle que la fiche (`buildValuePreview`) : ni valeur du bien ni écart tirés d'une estimation
  // non fiable (repli agrégé, ventes comparables trop peu nombreuses ou incertaines). La raison est
  // dite à leur place.
  const unreliableReason =
    marketRefusal ?? (medianPricePerM2 ? unreliableEstimateReason(marketEstimate) : null);
  const unreliableNotes = unreliableReason ? unreliableEstimateNotes(unreliableReason) : null;
  const estimatedMarketValue =
    surface && medianPricePerM2 && isReliableMarketEstimate(marketEstimate)
      ? Math.round(surface * medianPricePerM2)
      : null;
  const valuationLow = positiveNumber(marketEstimate?.estimatedValueLowEur);
  const valuationHigh = positiveNumber(marketEstimate?.estimatedValueHighEur);
  const hasValuationRange =
    valuationLow != null && valuationHigh != null && valuationLow <= valuationHigh;
  const estimatedMarketLow = hasValuationRange
    ? valuationLow
    : surface && p25PricePerM2
      ? Math.round(surface * p25PricePerM2)
      : null;
  const estimatedMarketHigh = hasValuationRange
    ? valuationHigh
    : surface && p75PricePerM2
      ? Math.round(surface * p75PricePerM2)
      : null;
  // Même règle que la fiche (`buildValuePreview`) : écart borné, arrondi à l'entier et jamais donné
  // pour un bien occupé ou d'occupation inconnue (la valeur ne tient pas compte de l'occupation).
  const gapWithheld = marketGapWithheldReason(sale.occupancy_status);
  const marketGap = resolveMarketGap({
    estimatedValueEur: estimatedMarketValue,
    startingPriceEur: startingPrice,
    startingPricePerM2,
  });
  const apparentDiscountPct =
    !gapWithheld && marketGap.status === "gap" ? marketGap.discountPct : null;
  // Phrase à la place du pourcentage, pour le dire au lieu de laisser un trou dans le rapport.
  const apparentDiscountNote = unreliableNotes
    ? unreliableNotes.gap
    : apparentDiscountPct == null && marketGap.status !== "unavailable"
      ? describeMarketGap({
          discountPct: null,
          discountNotSignificant: !gapWithheld && marketGap.status === "not_significant",
          startingPricePerM2:
            !gapWithheld && marketGap.status === "not_significant"
              ? marketGap.startingPricePerM2
              : null,
          gapWithheld,
        })
      : null;
  const grossYieldPct = yieldWithheld
    ? null
    : roundPercent(
        estimateSaleGrossYieldPct(
          { ...sale, starting_price_eur: startingPrice },
          surface,
          rentReference,
        ),
      );
  // A missing or withdrawn documentary score must remain unavailable.
  const score = roundedNumber(sale.investment_score);
  const scoreConfidence = roundPercent(
    score != null && typeof sale.score_confidence === "number" ? sale.score_confidence * 100 : null,
  );
  // `acquisition.price` vaut 0 sans mise à prix : le coût complet se réduirait aux frais fixes.
  const price = acquisition ? acquisition.price || null : startingPrice;
  const works = acquisition ? acquisition.works : ceilingSnapshot.works.amount;
  const priced = price != null ? acquisition : null;
  const totalCostPerM2 = surface && priced ? roundedNumber(priced.totalCost / surface) : null;
  const rentabilityScore = computeRentabilityScore({
    surface,
    price,
    works,
    fpt: acquisition?.fpt,
    // Un bien qui n'est pas un logement n'a aucun loyer de référence : « indisponible ».
    department: rentApplicable ? sale.department : null,
    rentReference,
    rentWithheldReason: yieldWithheld,
    // Les frais du régime de la vente (notaire : émoluments du notaire, organisation, négociation).
    acquisition,
    marketMarginPerM2: ceilingSnapshot.available ? ceilingSnapshot.marginPerM2 : null,
  });

  return {
    score,
    scoreConfidencePct: scoreConfidence,
    label: opportunityScoreLabel(score),
    summary: opportunitySummary({
      apparentDiscountPct,
      grossYieldPct,
      score,
      // Sans régime, aucun plafond n'est à compléter.
      ceilingAvailable: ceilingSnapshot.available || !acquisition,
      marketRefusal,
    }),
    startingPricePerM2,
    estimatedMarketValue,
    estimatedMarketValueNote: unreliableNotes?.value ?? null,
    marketRefusal,
    estimatedMarketLow,
    estimatedMarketHigh,
    estimatedMarketRangeLabel: hasValuationRange
      ? "Fourchette de valeur estimée"
      : "Repère P25-P75 des comparables appliqué à la surface",
    apparentDiscountPct,
    apparentDiscountNote,
    grossYieldPct,
    // Source du loyer derrière le rendement : la mention ANIL s'affiche avec lui (rapport, PDF).
    rentReference: isAnilRentReference(rentReference)
      ? {
          source: rentReference.source,
          reliability: rentReference.reliability,
          rentPerM2: rentReference.rentPerM2,
          vintage: rentReference.vintage,
          sourceUpdatedOn: rentReference.sourceUpdatedOn,
        }
      : null,
    rentabilityScore,
    acquisitionCosts: {
      price,
      acquisitionFeesTotal: priced ? Math.round(priced.acquisitionFeesTotal) : null,
      acquisitionFeesPct: priced ? roundPercent(priced.acquisitionFeesPct) : null,
      totalCost: priced ? Math.round(priced.totalCost) : null,
      totalCostPerM2,
      fpt: acquisition ? Math.round(acquisition.fpt) : null,
      works: Math.round(works),
    },
    bidCeiling: {
      available: ceilingSnapshot.available,
      maxBid: ceilingSnapshot.available ? ceilingSnapshot.maxBid : null,
      targetTotalCost: ceilingSnapshot.available ? ceilingSnapshot.targetTotalCost : null,
      marginTotal: ceilingSnapshot.available ? ceilingSnapshot.marginTotal : null,
      marginPerM2: ceilingSnapshot.available ? ceilingSnapshot.marginPerM2 : null,
    },
    scoreFactors: normalizeScoreFactors(sale.score_factors).slice(0, 5),
  };
}

/** Une vente reportée sans la date ni les créneaux de l'ancien calendrier ; toute autre vente, telle quelle. */
function withoutFormerHearing(sale: AuctionSale, now: Date): AuctionSale {
  if (sale.status !== "postponed") return sale;
  const stale = saleDateIsStale(sale, now);
  const current = (slot: ReturnType<typeof saleWindow>) =>
    stale || (slot && isDroppedSlot(sale, slot)) ? null : slot;
  return {
    ...sale,
    sale_date: stale ? null : sale.sale_date,
    sale_procedure: sale.sale_procedure && {
      ...sale.sale_procedure,
      sale_window: current(saleWindow(sale)),
      sale_session: current(saleSession(sale)),
    },
  };
}

export function buildReportSnapshot({
  sale,
  marketEstimate,
  partialRights = false,
  environmentalContext,
  activeComparables,
  cadastreParcels,
  dpeDiagnostics,
  piecesDpeClass = null,
  urbanPlanningSignals,
  valuationBacktest,
  ceilingSnapshot,
  plan,
  door = "plan",
  rentReference = null,
}: {
  rentReference?: RentReference | null;
  sale: AuctionSale;
  marketEstimate: MarketEstimate | null;
  /** L'annonce mentionne un droit partiel : la vente n'est pas estimée (`buildMarketSnapshot`). */
  partialRights?: boolean;
  environmentalContext?: EnvironmentalContext | null;
  activeComparables: ActiveComparableSales;
  cadastreParcels: StructuredCadastralParcel[];
  dpeDiagnostics: StructuredDpeDiagnostic[];
  /** Classe que donnent les pièces de la vente (`readPiecesDpeClasses`). */
  piecesDpeClass?: DpeClass | null;
  urbanPlanningSignals: StructuredUrbanPlanningSignal[];
  valuationBacktest: ValuationBacktestResult | null;
  ceilingSnapshot: ReturnType<typeof buildCeilingSnapshot>;
  plan: PlanEntitlements;
  /**
   * How the sale was reached: the offer, or the unlock of this sale. Through an unlock, every section
   * of the report is open, and the sale is read without what an unlock never opens (score and its
   * factors, sources: `unlockedSaleProjection`), whatever the caller passed.
   */
  door?: SaleFeatureDoor;
}) {
  if (door === "unlock") sale = unlockedSaleProjection(sale);
  const open = (feature: FeatureKey) => featureOpenFor(plan, door, feature);
  const generatedAt = new Date().toISOString();
  sale = withoutFormerHearing(sale, new Date(generatedAt));
  const surface = getSaleSurface(sale);
  const documents = collectSaleDocuments(sale);
  sale = withoutNamesToldByFields({ ...sale, documents_rich: documents });
  // L'analyse d'occupation lit les extraits ; le rapport, qui se partage, ne les reprend pas.
  const occupancyAnalysis = occupancyWithoutRiskQuotes(buildOccupancyAnalysis(sale));
  sale = { ...sale, risks: withoutHouseholdQuotes(sale.risks) };
  const risks = normalizeRisks(sale.risks).slice(0, 8);
  const marketRefusal = partialRights ? PARTIAL_RIGHTS_MENTION : null;
  const marketComparablesAnalysis = gateMarketComparablesAnalysis(
    buildMarketComparablesAnalysis(marketEstimate, marketRefusal),
    plan,
    door,
  );
  const valuationAudit = buildValuationAudit({
    sale,
    surfaceM2: surface.value,
    marketEstimate,
    marketRefusal,
  });
  const sourceTraceability = buildReportTraceability({
    sale,
    marketEstimate,
    marketRefusal,
    cadastreParcels,
    dpeDiagnostics,
    urbanPlanningSignals,
    environmentalContext,
    generatedAt,
  });
  // Classe donnée par l'annonce, lue par la règle unique (`extractDpe`, sans la base ADEME rapprochée par
  // adresse) : une valeur hors classe A à G (« Vierge ») ne compte pas comme un diagnostic fourni.
  const listingDpeClass = extractDpe(sale).class;
  const dpeAnalysis = buildDpeAnalysis(sale, dpeDiagnostics, piecesDpeClass);
  const cadastralAnalysis = buildCadastralAnalysis(sale, cadastreParcels);
  const nearbyServices = buildNearbyServicesAnalysis(sale);
  const demographicAnalysis = buildDemographicAnalysis({
    sale,
    marketEstimate,
    nearbyServices,
  });
  const renovationAnalysis = buildRenovationAnalysis({ sale, surfaceM2: surface.value });
  const streetFacadeAnalysis = open("property.streetFacade")
    ? buildStreetFacadeAnalysis(sale)
    : lockedStreetFacadeAnalysis();
  const neighborhoodAnalysis = open("property.neighborhoodAnalysis")
    ? buildNeighborhoodAnalysis({
        sale,
        marketEstimate,
        nearbyServices,
        streetFacade: streetFacadeAnalysis,
        environmentalContext,
        marketRefusal,
      })
    : lockedNeighborhoodAnalysis();
  const activeComparablesAnalysis = open("property.activeComparables")
    ? buildActiveComparablesAnalysis({
        sale,
        candidates: activeComparables.sales,
        scopeLabel: activeComparables.scopeLabel,
      })
    : lockedActiveComparablesAnalysis();
  const guarantee = saleGuarantee(sale);
  const auctionCostAnalysis = buildAuctionCostAnalysis({
    sale,
    acquisition: ceilingSnapshot.acquisition,
  });
  const urbanPlanningAnalysis = open("property.urbanPlanning")
    ? buildUrbanPlanningAnalysis({
        sale,
        documents,
        risks: sale.risks ?? [],
        structuredSignals: urbanPlanningSignals,
      })
    : lockedUrbanPlanningAnalysis();
  const hasDiagnostics =
    listingDpeClass != null ||
    documents.some((doc) =>
      /diagnostic|dpe|amiante|plomb|termite/i.test(`${doc.type} ${doc.label}`),
    );
  const legalAttentionAnalysis = buildLegalAttentionAnalysis({
    sale,
    documents,
    risks: sale.risks ?? [],
    cadastralAnalysis,
    occupancyAnalysis,
    auctionCostAnalysis,
    hasDiagnostics,
  });
  const audienceReadinessAnalysis = buildAudienceReadinessAnalysis({
    sale,
    documents,
    occupancyAnalysis,
    renovationAnalysis,
    legalAttentionAnalysis,
    bidCeilingAvailable: ceilingSnapshot.acquisition ? ceilingSnapshot.available : null,
    marketRefusal,
    now: new Date(generatedAt),
  });

  // Sans régime de frais, il n'y a pas de plafond auquel renvoyer.
  const worded = <T>(value: T): T =>
    ceilingSnapshot.acquisition ? value : withoutCeilingInstructions(value);
  return {
    generatedAt,
    plan: plan.plan,
    // Read back by `reportOpenThrough`: through an unlock, only a report built through it is served.
    door,
    sourceTraceability,
    sale: {
      id: sale.id,
      title: cleanSaleTitle(sale.title),
      city: sale.city,
      department: sale.department,
      address: sale.address,
      displayAddress: listingAddress(sale),
      propertyType: propertyTypeLabel(sale.property_type),
      startingPrice: sale.starting_price_eur,
      saleDate: sale.sale_date,
      // Seulement quand c'est le cas (`withoutFormerHearing`) : `reportSaleSchedule` le dit à la place de la date.
      ...(sale.status === "postponed" && !sale.sale_date && { postponedToUnknownDate: true }),
      saleWindow: saleWindow(sale),
      saleSession: saleSession(sale),
      saleTimeZone: saleTimeZone(sale),
      tribunal: sale.tribunal ?? sale.tribunal_name,
      // Type de vente (tribunal, notaire, État…) : la page « Dossier de financement » du PDF ne
      // cite la garantie de 10 % et le délai de deux mois que pour une vente au tribunal.
      venueType: getSaleProcedure(sale).venueType,
      // Contrôle du type de vente (« conflict » : les sources se contredisent) : la même page ne
      // applique alors aucune règle du tribunal.
      venueVerificationStatus: getSaleProcedure(sale).verificationStatus,
      // Cadre juridique (saisie immobilière, liquidation judiciaire…) : le délai de paiement du prix
      // de la même page en dépend ; absent ou « unknown », aucun délai n'y est présenté comme acquis.
      legalFramework: getSaleProcedure(sale).legalFramework,
      // Taux de la garantie indiqué dans l'annonce (vente notariale…) quand la fiche en calcule le
      // montant (`saleGuarantee`) : la même page le calcule sur la mise à prix.
      guaranteeRatePct:
        guarantee?.origin === "calculated" && guarantee.rateRead ? guarantee.ratePct : null,
      surface: surface.value,
      surfaceLabel: storedSurfaceLabel(surface),
      // Nature de la surface : présumée, le PDF et la page partagée le disent à côté des chiffres
      // calculés dessus (`presumedSurfaceNote`).
      surfaceKind: surface.kind,
      occupancy: occupancyAnalysis.label,
    },
    analysis: worded({
      valueEstimate: marketEstimate?.medianPricePerM2
        ? {
            medianPricePerM2: marketEstimate.medianPricePerM2,
            p25PricePerM2: marketEstimate.p25PricePerM2,
            p75PricePerM2: marketEstimate.p75PricePerM2,
            // Repli sur la médiane DVF agrégée : la phrase à la place de l'intervalle (n° 50).
            aggregateMedianNote: aggregateMedianSentence(marketEstimate),
            sampleSize: marketEstimate.sampleSize,
            qualityLabel: marketEstimate.qualityLabel,
            radiusM: marketEstimate.radiusM,
          }
        : null,
      marketComparablesAnalysis,
      valuationAudit,
      valuationBacktest: open("property.soldComparables") ? valuationBacktest : null,
      cadastralAnalysis,
      dpe: {
        ...dpeAnalysis,
        available: dpeAnalysis.available || hasDiagnostics,
      },
      auctionCostAnalysis,
      demographicAnalysis,
      occupancyAnalysis,
      renovationAnalysis,
      urbanPlanningAnalysis,
      streetFacadeAnalysis,
      neighborhoodAnalysis,
      activeComparablesAnalysis,
      audienceReadinessAnalysis,
      nearbyServices,
      legalAttentionAnalysis,
      opportunity: buildOpportunityAnalysis({
        sale,
        surfaceM2: surface.value,
        surfaceKind: surface.kind,
        marketEstimate,
        marketRefusal,
        ceilingSnapshot,
        rentReference,
      }),
      legalAttentionPoints: legalAttentionAnalysis.items
        .map((item) => `${item.label} : ${item.action}`)
        .slice(0, 8),
      risks,
      documentsCount: documents.length,
      sourceName: sale.source_name,
    }),
    gatedFeatures: planForSaleDoor(plan, door).features,
  };
}

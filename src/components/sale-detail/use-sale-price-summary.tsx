"use client";

import { useQuery } from "@tanstack/react-query";
import { isMarketGapPosition } from "@/components/sale-detail/MarketReference";
import type {
  PriceSummaryCeiling,
  PriceSummaryValue,
} from "@/components/sale-detail/PriceSummaryCard";
import { ClosedForSale } from "@/components/sale-detail/UnlockCallToAction";
import { VisitorCeilingSignupAction } from "@/components/sale-detail/VisitorCeilingSignupAction";
import {
  ceilingConfidence,
  type CeilingHypotheses,
  type CeilingPlan,
} from "@/lib/bid-ceiling-engine";
import { ceilingGapText, UNPROFITABLE_HEADLINE, type CeilingGap } from "@/lib/bid-ceiling-gaps";
import { fetchValuePreview } from "@/lib/client-api";
import type { FeeRegime } from "@/lib/fee-regime";
import { showsPointEstimate, type SaleMarketEstimate } from "@/lib/market-estimate-ceiling";
import { estimateSourceNote } from "@/lib/market-estimate-display";
import { marketGapWithheldReason, type PublicMarketGapBand } from "@/lib/market-gap-band";
import type { MarketEstimate } from "@/lib/market.server";
import * as queryKeys from "@/lib/query-keys";
import type { SaleAccessMode } from "@/lib/query-keys";
import type { SaleOverNotice } from "@/lib/sale-over-notice";
import type { AuctionSale } from "@/lib/types";
import { buildValuePreview, type ValuePreview } from "@/lib/value-preview";

/**
 * Ce que la fiche dit du prix face à la valeur et au plafond, pour ce lecteur : l'aperçu de valeur
 * ou le seul niveau d'écart (repère marché), puis la case « Le prix » (valeur et plafond), la valeur
 * comparée à la mise à prix (réglette, tête « Votre analyse ») et la fourchette de l'estimation
 * détaillée.
 */
export function useSalePriceSummary({
  saleId,
  access,
  signedIn,
  publicDemo,
  displaySale,
  startingPrice,
  fullData,
  valuationConflict,
  criticalAnalysisInputsBlocked,
  priceBlocked,
  marketEstimateOverride,
  marketEstimate,
  detailedMarketEstimate,
  marketPending,
  signupHref,
  ceilingPromised,
  ceilingEnabled,
  heroCeiling,
  heroCeilingUnreachable,
  ceilingMissing,
  ceilingHypotheses,
  ceilingPlan,
  feeRegime,
  overNotice,
}: {
  saleId: string;
  access: SaleAccessMode;
  signedIn: boolean;
  publicDemo: boolean;
  displaySale: AuctionSale;
  /** Mise à prix affichée : `null` sans montant publié ou pendant la vérification du prix. */
  startingPrice: number | null;
  fullData: boolean;
  valuationConflict: string | null;
  criticalAnalysisInputsBlocked: boolean;
  priceBlocked: boolean;
  marketEstimateOverride: MarketEstimate | null;
  marketEstimate: SaleMarketEstimate | null;
  detailedMarketEstimate: MarketEstimate | null;
  marketPending: boolean;
  /** Inscription proposée au visiteur ; `null` pour un compte, l'annonce exemple ou pendant la session. */
  signupHref: string | null;
  ceilingPromised: boolean;
  ceilingEnabled: boolean;
  heroCeiling: number | null;
  heroCeilingUnreachable: boolean;
  ceilingMissing: CeilingGap | null;
  ceilingHypotheses: CeilingHypotheses;
  ceilingPlan: CeilingPlan;
  feeRegime: FeeRegime | null;
  /** Vente reportée, annulée ou passée ; `null` : à venir. */
  overNotice: SaleOverNotice | null;
}) {
  // Repère marché et carte « Le prix » : la fourchette de valeur du même aperçu que le panneau de
  // prix (clé de requête partagée), ou son seul niveau d'écart pour une vente que le compte gratuit
  // n'a pas débloquée. Un visiteur n'y a pas droit ; l'annonce exemple la calcule sur son
  // estimation fictive. Rien tant que la valeur ou le prix sont en cours de vérification.
  const valuePreviewQuery = useQuery({
    queryKey: queryKeys.valuePreview(saleId, access),
    queryFn: () => fetchValuePreview(saleId),
    enabled: signedIn && !publicDemo,
    staleTime: 60 * 60_000,
    retry: false,
  });
  const valueGuarded = Boolean(valuationConflict || criticalAnalysisInputsBlocked || priceBlocked);
  const valuePreviewResponse = signedIn && !valueGuarded ? valuePreviewQuery.data : undefined;
  const rawValuePreview = valueGuarded
    ? null
    : publicDemo
      ? marketEstimateOverride
        ? buildValuePreview(marketEstimateOverride, startingPrice, displaySale.occupancy_status)
        : null
      : valuePreviewResponse?.access === "full" && valuePreviewResponse.available
        ? valuePreviewResponse
        : null;
  // Le serveur retient l'écart sur l'occupation brute ; la fiche le retient aussi quand l'occupation
  // affichée n'est pas un bien libre connu (relecture IA en cours : `displaySale` la met à `null`).
  const occupancyGapWithheld = marketGapWithheldReason(displaySale.occupancy_status);
  // Le niveau d'écart d'une vente non débloquée, ou la raison d'une vente ouverte sans estimation.
  const servedBand = valuePreviewResponse?.band ?? null;
  const marketGapBand: PublicMarketGapBand | null =
    servedBand && occupancyGapWithheld && isMarketGapPosition(servedBand)
      ? occupancyGapWithheld
      : servedBand;
  const valuePreview: ValuePreview | null =
    rawValuePreview && occupancyGapWithheld && !rawValuePreview.gapWithheld
      ? {
          ...rawValuePreview,
          gapWithheld: occupancyGapWithheld,
          discountPct: null,
          discountNotSignificant: false,
          startingPricePerM2: null,
        }
      : rawValuePreview;
  // Fourchette de l'estimation détaillée (offre Analyse) : case « Valeur estimée » et réglette.
  const marketRange =
    detailedMarketEstimate?.actionable &&
    (detailedMarketEstimate.estimatedValueLowEur ?? 0) > 0 &&
    (detailedMarketEstimate.estimatedValueHighEur ?? 0) > 0
      ? {
          low: detailedMarketEstimate.estimatedValueLowEur!,
          high: detailedMarketEstimate.estimatedValueHighEur!,
        }
      : null;
  const priceSummaryValue: PriceSummaryValue | null = valueGuarded
    ? null
    : fullData && marketEstimate && showsPointEstimate(marketEstimate)
      ? {
          kind: "amount",
          amount: Math.round((marketEstimate.estimatedValueEur ?? 0) / 1000) * 1000,
          note: estimateSourceNote(marketEstimate),
          range: marketRange,
        }
      : valuePreview?.lowEur != null && valuePreview.highEur != null
        ? { kind: "range", low: valuePreview.lowEur, high: valuePreview.highEur }
        : marketGapBand
          ? { kind: "band", band: marketGapBand }
          : signupHref
            ? { kind: "signup", href: signupHref }
            : (signedIn && valuePreviewQuery.isLoading) || marketPending
              ? { kind: "pending" }
              : null;
  // Valeur d'un bien libre : jamais placée face à la mise à prix d'un bien occupé ou d'occupation
  // inconnue (réglette, tête « Votre analyse ») ; la case « Le prix » la libelle comme telle.
  const comparedValue =
    !occupancyGapWithheld && priceSummaryValue?.kind === "amount" ? priceSummaryValue.amount : null;
  const ceilingNote = overNotice?.ceilingNote;
  const priceSummaryCeiling: PriceSummaryCeiling | null = !ceilingPromised
    ? null
    : overNotice?.closed && ceilingNote
      ? { kind: "note", note: ceilingNote }
      : fullData
        ? valuationConflict || criticalAnalysisInputsBlocked
          ? { kind: "note", note: "En cours de vérification" }
          : heroCeiling != null
            ? {
                kind: "amount",
                amount: heroCeiling,
                note: `selon vos hypothèses${ceilingNote ? `, ${ceilingNote}` : ""}`,
                reliability: ceilingConfidence(ceilingHypotheses).label,
                startGap: startingPrice != null ? ceilingPlan.startingPriceGap : null,
                startTerm: feeRegime?.labels.referencePriceTerm,
              }
            : heroCeilingUnreachable
              ? { kind: "note", note: UNPROFITABLE_HEADLINE }
              : ceilingEnabled && marketPending
                ? { kind: "note", note: "Calcul…" }
                : ceilingMissing
                  ? { kind: "note", note: ceilingGapText(ceilingMissing) }
                  : null
        : signupHref
          ? {
              kind: "locked",
              action: <VisitorCeilingSignupAction signupHref={signupHref} />,
            }
          : { kind: "locked", action: <ClosedForSale /> };
  return {
    valuePreviewLoading: valuePreviewQuery.isLoading,
    valueGuarded,
    occupancyGapWithheld,
    marketGapBand,
    valuePreview,
    marketRange,
    priceSummaryValue,
    comparedValue,
    priceSummaryCeiling,
  };
}

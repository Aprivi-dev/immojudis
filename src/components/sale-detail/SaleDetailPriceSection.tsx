"use client";

import { useMemo, type ReactNode } from "react";
import dynamic from "next/dynamic";
import { CeilingPlanner } from "@/components/ceiling/CeilingPlanner";
import type { useCeilingChoices } from "@/components/ceiling/use-ceiling-choices";
import { SaleSignalFeedback } from "@/components/SaleSignalFeedback";
import { CourtPriceScale } from "@/components/sale-detail/CourtPriceScale";
import { ListingBudget } from "@/components/sale-detail/ListingBudget";
import { DetailPart } from "@/components/sale-detail/SaleDetailLayout";
import panelStyles from "@/components/sale-detail/SaleDetailPanels.module.css";
import { adjudicationVersusCeilingLine } from "@/lib/adjudication-vs-ceiling";
import type { AiReviewProjectionReadModel, AiReviewRequestStatus } from "@/lib/ai-review-guard";
import type { CeilingHypotheses, CeilingPlan } from "@/lib/bid-ceiling-engine";
import { buildDpeAnalysis } from "@/lib/dpe-analysis";
import type { FeeRegime } from "@/lib/fee-regime";
import { formatSurface } from "@/lib/format";
import { leaseMentionText } from "@/lib/lease-mention";
import { isMarketGapPosition, type PublicMarketGapBand } from "@/lib/market-gap-band";
import type { SaleAccessMode } from "@/lib/query-keys";
import { getMarketValuationSurfaces, type BuiltSurfaceGap } from "@/lib/surface";
import type { AuctionSale } from "@/lib/types";

// « Mon plafond face au tribunal » (n° 92) : chargé à la demande, hors du JavaScript initial de la fiche.
const CeilingVsCourt = dynamic(
  () => import("@/components/sale-detail/CeilingVsCourt").then((module) => module.CeilingVsCourt),
  { loading: () => null },
);

/**
 * Partie « Le prix » de la fiche : d'où vient le plafond. Estimation à relancer, prix d'adjudication
 * face au plafond, repère marché et réglette, puis le calcul. Les montants qui décident sont dans le
 * panneau d'à côté (`SaleDecisionPanel`).
 */
export function SaleDetailPriceSection({
  saleId,
  displaySale,
  access,
  fullData,
  publicDemo,
  userId,
  feeRegime,
  nothingToPrepare,
  valuationConflict,
  marketError,
  partialRights,
  salePast,
  marketRetrying,
  onRetryMarket,
  marketPending,
  marketReference,
  marketGapBand,
  ceilingTermWithArticle,
  marketRange,
  valueReason,
  startingPrice,
  startLabelText,
  leaseSources,
  comparedValue,
  aiReviewProjections,
  aiReviewStatus,
  heroCeiling,
  ceilingHypotheses,
  ceilingPlan,
  ceilingChoices,
  ceilingCustomised,
  onEditWorks,
  surface,
  surfaceEnteredByUser,
  surfaceEntryOpen,
  surfaceGap,
  saveAction,
  statisticsAvailable,
}: {
  saleId: string;
  displaySale: AuctionSale;
  access: SaleAccessMode;
  /** Les données de la vente sont ouvertes (offre Analyse, ou vente débloquée par le compte gratuit). */
  fullData: boolean;
  publicDemo: boolean;
  userId: string | undefined;
  /** Régime de frais de la vente quand son calcul est ouvert ; `null` : pas de plafond. */
  feeRegime: FeeRegime | null;
  /** Vente annulée ou passée : le calcul est replié, plus rien à préparer. */
  nothingToPrepare: boolean;
  valuationConflict: string | null;
  /** Estimation de marché en échec, à relancer ; `null` : rien à signaler. */
  marketError: string | null;
  /** L'annonce mentionne un droit partiel : rien à relancer, la vente n'est pas estimée. */
  partialRights: boolean;
  /** La vente est passée : l'estimation manquante ne sera plus calculée, rien à relancer non plus. */
  salePast: boolean;
  marketRetrying: boolean;
  onRetryMarket: () => void;
  marketPending: boolean;
  /** « Repère marché » (`MarketReference`) ; `null` tant que la valeur ou le prix sont en vérification. */
  marketReference: ReactNode;
  /** Le niveau d'écart d'une vente que le compte n'a pas débloquée. */
  marketGapBand: PublicMarketGapBand | null;
  /** « l'enchère plafond » de cette vente ; `null` sans plafond ouvert pour elle. */
  ceilingTermWithArticle: string | null;
  /** Fourchette de marché de la réglette ; `null` : pas de fourchette comparable à la mise à prix. */
  marketRange: { low: number; high: number } | null;
  valueReason: string;
  startingPrice: number | null;
  startLabelText: string;
  /** Où un locataire ou un bail est cité pour un bien annoncé libre ; vide : nulle part. */
  leaseSources: readonly string[];
  comparedValue: number | null;
  aiReviewProjections: readonly AiReviewProjectionReadModel[] | null;
  aiReviewStatus: AiReviewRequestStatus;
  heroCeiling: number | null;
  ceilingHypotheses: CeilingHypotheses;
  ceilingPlan: CeilingPlan;
  ceilingChoices: ReturnType<typeof useCeilingChoices>;
  /** Une hypothèse autre que les travaux diffère du point de départ. */
  ceilingCustomised: boolean;
  onEditWorks: () => void;
  surface: number | null;
  surfaceEnteredByUser: boolean;
  surfaceEntryOpen: boolean;
  surfaceGap: BuiltSurfaceGap | null;
  /** « Enregistrer ce plafond » (offre Analyse), chargé avec « Mon dossier ». */
  saveAction: ReactNode;
  statisticsAvailable: boolean;
}) {
  // Après la vente : le prix d'adjudication connu, placé par rapport au plafond du compte (neutre).
  const adjudicationLine = adjudicationVersusCeilingLine({
    adjudicationEur: displaySale.adjudication_price_eur,
    ceilingEur: heroCeiling,
    saleDate: displaySale.sale_date,
    ceilingTerm: feeRegime?.labels.ceilingTerm,
    byOffers: feeRegime?.labels.byOffers,
  });
  const neverEstimated = partialRights || salePast;
  const dpeClass = useMemo(() => buildDpeAnalysis(displaySale).class, [displaySale]);

  const calculation = (
    <div>
      {leaseSources.length && ceilingHypotheses.occupation.case === "libre" ? (
        <p className={panelStyles.surfaceCaution}>
          Plafond calculé pour un bien libre. {leaseMentionText(leaseSources)}{" "}
          {
            "Vérifiez l’occupation\u00a0; si le bien est loué, changez-la dans «\u00a0Modifier les hypothèses\u00a0»."
          }
        </p>
      ) : null}
      <CeilingPlanner
        hypotheses={ceilingHypotheses}
        plan={ceilingPlan}
        choices={ceilingChoices.choices}
        customised={ceilingCustomised}
        onChoicesChange={ceilingChoices.update}
        onReset={ceilingChoices.reset}
        onEditWorks={onEditWorks}
        marketLoading={marketPending}
        valueReason={valueReason}
        partialRights={partialRights}
        dpeClass={dpeClass}
        surfaceEntryHref={surfaceEntryOpen && userId ? "#mon-dossier" : null}
        surfaceGap={surfaceGap}
        saveAction={saveAction}
      />
      {statisticsAvailable && heroCeiling != null && userId && !publicDemo ? (
        <CeilingVsCourt saleId={saleId} ceiling={heroCeiling} access={access} userKey={userId} />
      ) : null}
    </div>
  );

  const calculationShown = fullData && feeRegime != null && !valuationConflict;

  return (
    <DetailPart
      id="prix"
      title={
        calculationShown && !nothingToPrepare
          ? `D’où vient votre ${feeRegime.labels.ceilingTerm}`
          : "Prix et marché"
      }
    >
      {marketError != null ? (
        <div className={panelStyles.warning} role="status" aria-live="polite">
          <div>
            <strong>
              {neverEstimated ? "Pas d’estimation de marché" : "Estimation de marché à compléter"}
            </strong>
            <p>{marketError}</p>
          </div>
          {neverEstimated ? null : (
            <button type="button" onClick={onRetryMarket} disabled={marketRetrying}>
              {marketRetrying ? "Calcul en cours…" : "Relancer l’estimation"}
            </button>
          )}
        </div>
      ) : null}
      {adjudicationLine ? (
        <p data-testid="adjudication-vs-ceiling" className="text-lg font-semibold">
          {adjudicationLine}
        </p>
      ) : null}
      <div id="summary" className="grid gap-6">
        {valuationConflict ? (
          <div role="alert" className={panelStyles.warning}>
            <div>
              <h3>Estimation suspendue : données contradictoires</h3>
              <p>{valuationConflict}</p>
              {fullData ? (
                <p>Les caractéristiques seront vérifiées par Immojudis avant toute mise à jour.</p>
              ) : (
                <a href="#rendez-vous">Consulter les coordonnées du dossier</a>
              )}
            </div>
          </div>
        ) : (
          marketReference
        )}
        {calculationShown ? (
          <>
            <CourtPriceScale
              saleId={saleId}
              access={access}
              userKey={userId}
              courtEnabled={statisticsAvailable && Boolean(userId) && !publicDemo}
              startingPrice={startingPrice}
              startLabel={startLabelText}
              ceiling={nothingToPrepare ? null : heroCeiling}
              value={comparedValue}
              range={marketRange}
            />
            {surfaceEnteredByUser ? (
              <p className={panelStyles.surfaceCaution}>
                Surface saisie par vous : {formatSurface(surface ?? 0)}, lue dans les pièces. Elle
                sert à votre seul calcul ; l’annonce n’est pas modifiée.
              </p>
            ) : getMarketValuationSurfaces(displaySale).builtSurfaceEstimated ? (
              <p className={panelStyles.surfaceCaution}>
                Surface provisoire :{" "}
                {getMarketValuationSurfaces(displaySale).builtSurfaceAssumption}. Aucun plafond
                n’est calculé sur elle.
              </p>
            ) : null}
          </>
        ) : fullData && !valuationConflict ? (
          <p className="max-w-[78ch] text-ink-soft">
            Les frais et les modalités dépendent des conditions publiées par l’organisateur.{" "}
            <a
              href="#participation"
              className="font-semibold text-gold-text underline underline-offset-4"
            >
              Voir les conditions de la vente
            </a>
          </p>
        ) : null}
        {!fullData && marketGapBand && isMarketGapPosition(marketGapBand) ? (
          <div>
            {ceilingTermWithArticle ? (
              <p className="max-w-[78ch]">
                {`Reste à savoir jusqu’où aller une fois les frais, les travaux et la libération du bien comptés : c’est le calcul de ${ceilingTermWithArticle}.`}
              </p>
            ) : null}
            <SaleSignalFeedback saleId={saleId} signal="market_gap_band" />
          </div>
        ) : null}
      </div>
      {calculationShown ? (
        <div id="calculation">
          {nothingToPrepare ? (
            <details className="border-b border-rule">
              <summary className="ruled-link">Voir le calcul du plafond</summary>
              {calculation}
            </details>
          ) : (
            calculation
          )}
        </div>
      ) : fullData ? (
        <details className="border-b border-rule">
          <summary className="ruled-link">Frais et hypothèses</summary>
          <ListingBudget
            sale={displaySale}
            aiReviewProjections={aiReviewProjections}
            aiReviewStatus={aiReviewStatus}
          />
        </details>
      ) : null}
    </DetailPart>
  );
}

"use client";

import { useMemo, type ReactNode } from "react";
import dynamic from "next/dynamic";
import { LaunchOfferIncludedTag } from "@/components/LaunchOfferIncludedTag";
import { CeilingPlanner } from "@/components/ceiling/CeilingPlanner";
import { Terme } from "@/components/ceiling/Terme";
import type { useCeilingChoices } from "@/components/ceiling/use-ceiling-choices";
import { AuctionScenariosSection } from "@/components/sale-detail/AuctionScenariosSection";
import { CourtPriceScale } from "@/components/sale-detail/CourtPriceScale";
import { ListingBudget } from "@/components/sale-detail/ListingBudget";
import {
  PriceSummaryCard,
  type PriceSummaryCeiling,
  type PriceSummaryValue,
} from "@/components/sale-detail/PriceSummaryCard";
import {
  DiscoveryDecisionPanel,
  NonJudicialDecisionPanel,
} from "@/components/sale-detail/SaleDetailDecisionPanels";
import { DetailSection, WhenNear } from "@/components/sale-detail/SaleDetailLayout";
import layoutStyles from "@/components/sale-detail/SaleDetailLayout.module.css";
import { TribunalEstimationEvidence } from "@/components/sale-detail/SaleDetailMarket";
import panelStyles from "@/components/sale-detail/SaleDetailPanels.module.css";
import type { CeilingWording } from "@/components/sale-detail/SaleListing";
import { SaleOverNotice } from "@/components/sale-detail/SaleOverNotice";
import { SalePassagesSection } from "@/components/sale-detail/SalePassagesSection";
import { adjudicationVersusCeilingLine } from "@/lib/adjudication-vs-ceiling";
import type { AiReviewProjectionReadModel, AiReviewRequestStatus } from "@/lib/ai-review-guard";
import type { CeilingHypotheses, CeilingPlan } from "@/lib/bid-ceiling-engine";
import { buildDpeAnalysis } from "@/lib/dpe-analysis";
import type { FeeRegime, FeeRegimeKey } from "@/lib/fee-regime";
import { formatSurface } from "@/lib/format";
import type { MarketEstimate } from "@/lib/market.server";
import { leaseMentionText } from "@/lib/lease-mention";
import type { SaleAccessMode } from "@/lib/query-keys";
import type { SaleOverNotice as SaleOverNoticeText } from "@/lib/sale-over-notice";
import { getSaleProcedure } from "@/lib/sale-procedure";
import { getMarketValuationSurfaces } from "@/lib/surface";
import type { AuctionSale } from "@/lib/types";

// « Mon plafond face au tribunal » (n° 92) : chargé à la demande, hors du JavaScript initial de la fiche.
const CeilingVsCourt = dynamic(
  () => import("@/components/sale-detail/CeilingVsCourt").then((module) => module.CeilingVsCourt),
  { loading: () => null },
);

/**
 * Section 02 de la fiche, « Prix et plafond » : estimation à relancer, prix d'adjudication face au
 * plafond, case « Le prix », réglette ou panneau de décision, calcul du plafond, scénarios d'enchères,
 * perspective du tribunal et historique de la vente.
 */
export function SaleDetailPriceSection({
  saleId,
  displaySale,
  access,
  fullData,
  publicDemo,
  userId,
  authLoading,
  feeRegime,
  ceilingOpen,
  openFeeRegimes,
  valuationConflict,
  criticalAnalysisInputsBlocked,
  priceBlocked,
  detailedMarketEstimate,
  marketError,
  partialRights,
  salePast,
  marketRetrying,
  onRetryMarket,
  marketLoading,
  marketPending,
  marketRange,
  valueReason,
  startingPrice,
  startLabelText,
  priceSummaryValue,
  priceSummaryCeiling,
  overNotice,
  leaseSources,
  comparedValue,
  occupancyGapWithheld,
  ceilingWording,
  ceilingSummaryLabel,
  aiReviewProjections,
  aiReviewStatus,
  analysisPanel,
  heroCeiling,
  ceilingHypotheses,
  ceilingPlan,
  ceilingChoices,
  onEditWorks,
  surface,
  surfaceEnteredByUser,
  surfaceEntryOpen,
  saveAction,
  statisticsAvailable,
  hasVerifiedTribunal,
  force,
  budgetOpen,
  onBudgetOpenChange,
  tribunalPerspectiveOpen,
  onTribunalPerspectiveOpenChange,
}: {
  saleId: string;
  displaySale: AuctionSale;
  access: SaleAccessMode;
  /** Les données de la vente sont ouvertes (offre Analyse, ou vente débloquée par le compte gratuit). */
  fullData: boolean;
  publicDemo: boolean;
  userId: string | undefined;
  authLoading: boolean;
  /** Régime de frais de la vente quand son calcul est ouvert ; `null` : pas de plafond. */
  feeRegime: FeeRegime | null;
  /** Le plafond est ouvert : la vente a un régime de frais ouvert (règle de la fiche). */
  ceilingOpen: boolean;
  openFeeRegimes?: readonly FeeRegimeKey[];
  valuationConflict: string | null;
  criticalAnalysisInputsBlocked: boolean;
  priceBlocked: boolean;
  detailedMarketEstimate: MarketEstimate | null;
  /** Estimation de marché en échec, à relancer ; `null` : rien à signaler. */
  marketError: string | null;
  /** L'annonce mentionne un droit partiel : rien à relancer, la vente n'est pas estimée. */
  partialRights: boolean;
  /** La vente est passée : l'estimation manquante ne sera plus calculée, rien à relancer non plus. */
  salePast: boolean;
  marketRetrying: boolean;
  onRetryMarket: () => void;
  marketLoading: boolean;
  marketPending: boolean;
  marketRange: { low: number; high: number } | null;
  valueReason: string;
  startingPrice: number | null;
  startLabelText: string;
  priceSummaryValue: PriceSummaryValue | null;
  priceSummaryCeiling: PriceSummaryCeiling | null;
  /** Vente reportée, annulée ou passée : dit au-dessus du calcul, replié quand il n'y a plus rien à préparer. */
  overNotice: SaleOverNoticeText | null;
  /** Où un locataire ou un bail est cité pour un bien annoncé libre ; vide : nulle part. */
  leaseSources: readonly string[];
  comparedValue: number | null;
  occupancyGapWithheld: "occupied" | "occupancy_unknown" | null;
  ceilingWording: CeilingWording | null;
  ceilingSummaryLabel: string;
  aiReviewProjections: readonly AiReviewProjectionReadModel[] | null;
  aiReviewStatus: AiReviewRequestStatus;
  /** Le panneau collant « Votre analyse » porte déjà les montants de la case « Le prix ». */
  analysisPanel: boolean;
  heroCeiling: number | null;
  ceilingHypotheses: CeilingHypotheses;
  ceilingPlan: CeilingPlan;
  ceilingChoices: ReturnType<typeof useCeilingChoices>;
  onEditWorks: () => void;
  surface: number | null;
  surfaceEnteredByUser: boolean;
  surfaceEntryOpen: boolean;
  /** « Enregistrer ce plafond » (offre Analyse), chargé avec « Mon dossier ». */
  saveAction: ReactNode;
  statisticsAvailable: boolean;
  hasVerifiedTribunal: boolean;
  /** Une ancre a demandé la section : ses blocs lourds montent sans attendre le défilement. */
  force: boolean;
  budgetOpen: boolean;
  onBudgetOpenChange: (open: boolean) => void;
  tribunalPerspectiveOpen: boolean;
  onTribunalPerspectiveOpenChange: (open: boolean) => void;
}) {
  // Après la vente : le prix d'adjudication connu, placé par rapport au plafond du compte (neutre).
  const adjudicationLine = adjudicationVersusCeilingLine({
    adjudicationEur: displaySale.adjudication_price_eur,
    ceilingEur: criticalAnalysisInputsBlocked ? null : heroCeiling,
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
      <LaunchOfferIncludedTag className="mb-2" />
      <CeilingPlanner
        hypotheses={ceilingHypotheses}
        plan={ceilingPlan}
        choices={ceilingChoices.choices}
        onChoicesChange={ceilingChoices.update}
        onReset={ceilingChoices.reset}
        onEditWorks={onEditWorks}
        marketLoading={marketPending}
        valueReason={valueReason}
        partialRights={partialRights}
        dpeClass={dpeClass}
        surfaceEntryHref={surfaceEntryOpen && userId ? "#mon-dossier" : null}
        saveAction={saveAction}
      />
      {statisticsAvailable && heroCeiling != null && userId && !publicDemo ? (
        <CeilingVsCourt saleId={saleId} ceiling={heroCeiling} access={access} userKey={userId} />
      ) : null}
    </div>
  );

  return (
    <DetailSection
      id="prix"
      title={
        ceilingOpen && feeRegime ? `Prix et ${feeRegime.labels.ceilingTerm}` : "Prix et marché"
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
        <p data-testid="adjudication-vs-ceiling" className="text-sm font-medium text-foreground">
          {adjudicationLine}
        </p>
      ) : null}
      {startingPrice != null || priceSummaryValue || priceSummaryCeiling ? (
        // Le panneau « Votre analyse » porte déjà ces montants : collant, il les garde à l'écran.
        <div className={analysisPanel ? layoutStyles.repeatedInSide : undefined}>
          <PriceSummaryCard
            startLabel={
              getSaleProcedure(displaySale).venueType === "state" ? (
                "Prix publié"
              ) : ceilingWording?.byOffers ? (
                <Terme terme="premiere-offre">Première offre possible</Terme>
              ) : (
                <Terme terme="mise-a-prix">Mise à prix</Terme>
              )
            }
            startingPrice={startingPrice}
            value={priceSummaryValue}
            valueWithheld={occupancyGapWithheld}
            ceilingLabel={
              <Terme terme={ceilingWording?.byOffers ? "offre-plafond" : "enchere-plafond"}>
                {ceilingSummaryLabel}
              </Terme>
            }
            ceiling={priceSummaryCeiling}
            // Dans la section du prix, le calcul (ou le panneau de prix) suit juste en dessous.
            detailHref={null}
          />
        </div>
      ) : null}
      <div id="summary" className="scroll-mt-2">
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
        ) : fullData && ceilingOpen ? (
          <>
            <CourtPriceScale
              saleId={saleId}
              access={access}
              userKey={userId}
              courtEnabled={statisticsAvailable && Boolean(userId) && !publicDemo}
              startingPrice={startingPrice}
              startLabel={startLabelText}
              ceiling={criticalAnalysisInputsBlocked || overNotice?.closed ? null : heroCeiling}
              value={comparedValue}
              range={occupancyGapWithheld ? null : marketRange}
            />
            {surfaceEnteredByUser ? (
              <p className={panelStyles.surfaceCaution}>
                Surface saisie par vous : {formatSurface(surface ?? 0)}, lue dans les pièces. Elle
                sert à votre seul calcul ; l’annonce n’est pas modifiée.
              </p>
            ) : getMarketValuationSurfaces(displaySale).builtSurfaceEstimated ? (
              <p className={panelStyles.surfaceCaution}>
                Surface provisoire :{" "}
                {getMarketValuationSurfaces(displaySale).builtSurfaceAssumption}. À confirmer avant
                de retenir ce plafond.
              </p>
            ) : null}
          </>
        ) : fullData ? (
          <NonJudicialDecisionPanel
            sale={displaySale}
            marketEstimate={detailedMarketEstimate}
            marketLoading={marketLoading}
            partialRights={partialRights}
            priceBlocked={priceBlocked}
          />
        ) : access === "discovery" ? (
          <DiscoveryDecisionPanel sale={displaySale} openFeeRegimes={openFeeRegimes} />
        ) : null}
      </div>
      {fullData && ceilingOpen && !valuationConflict ? (
        <div id="calculation" className="scroll-mt-2">
          {overNotice ? <SaleOverNotice notice={overNotice} /> : null}
          {overNotice?.closed ? (
            <details className={panelStyles.disclosure}>
              <summary>Voir le calcul du plafond</summary>
              {calculation}
            </details>
          ) : (
            calculation
          )}
        </div>
      ) : fullData ? (
        <details className={panelStyles.disclosure} open={budgetOpen}>
          <summary
            onClick={(event) => {
              event.preventDefault();
              onBudgetOpenChange(!budgetOpen);
            }}
          >
            Frais et hypothèses
          </summary>
          <ListingBudget
            sale={displaySale}
            aiReviewProjections={aiReviewProjections}
            aiReviewStatus={aiReviewStatus}
          />
        </details>
      ) : null}
      {statisticsAvailable && fullData ? (
        <WhenNear force={force} placeholder="Scénarios d’enchères…">
          <AuctionScenariosSection
            saleId={saleId}
            enabled={!publicDemo}
            access={access}
            userKey={userId}
          />
        </WhenNear>
      ) : null}
      {fullData && !publicDemo && hasVerifiedTribunal ? (
        <TribunalEstimationEvidence
          sale={displaySale}
          valuationConflict={Boolean(valuationConflict)}
          statisticsAvailable={statisticsAvailable}
          open={tribunalPerspectiveOpen}
          onOpenChange={onTribunalPerspectiveOpenChange}
        />
      ) : null}
      <WhenNear force={force} placeholder="Historique de la vente…" minHeight={120}>
        <SalePassagesSection
          saleId={saleId}
          startingPrice={startingPrice}
          enabled={!publicDemo && !authLoading && Boolean(userId)}
          access={access}
          userKey={userId}
        />
      </WhenNear>
    </DetailSection>
  );
}

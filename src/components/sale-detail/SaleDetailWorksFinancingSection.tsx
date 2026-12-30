"use client";

import dynamic from "next/dynamic";
import type { ReadingQueryArgs } from "@/components/sale-detail/DocumentReadingSection";
import type { FinancingDraft, FinancingResult } from "@/components/sale-detail/FinancingSimulator";
import type { ListingRentalDraft } from "@/components/sale-detail/ListingRental";
import { Fold, WhenNear } from "@/components/sale-detail/SaleDetailLayout";
import panelStyles from "@/components/sale-detail/SaleDetailPanels.module.css";
import { ClosedForSaleBlock } from "@/components/sale-detail/UnlockCallToAction";
import type { AiReviewProjectionReadModel, AiReviewRequestStatus } from "@/lib/ai-review-guard";
import {
  maxWorksAtBid,
  type CeilingHypotheses,
  type CeilingWorksKey,
} from "@/lib/bid-ceiling-engine";
import { formatPrice } from "@/lib/format";
import type { WorksScenarioKey } from "@/lib/profitability";
import type { AuctionSale } from "@/lib/types";
import type { WorksBreakdownItem } from "@/lib/works-breakdown";

const ListingWorks = dynamic(
  () => import("@/components/sale-detail/ListingWorks").then((module) => module.ListingWorks),
  {
    loading: () => <p className="text-ink-soft">Chargement des travaux…</p>,
  },
);
const FinancingSimulator = dynamic(
  () =>
    import("@/components/sale-detail/FinancingSimulator").then(
      (module) => module.FinancingSimulator,
    ),
  {
    loading: () => <p className="text-ink-soft">Chargement du financement…</p>,
  },
);
const ListingRental = dynamic(() =>
  import("@/components/sale-detail/ListingRental").then((module) => module.ListingRental),
);

const WORKS_TITLE = "Travaux et état du bien";

/** « Travaux et état du bien » et « Financement et location » du dossier, repliés. */
export function SaleDetailWorksFinancingSection({
  saleId,
  displaySale,
  fullData,
  reading,
  forceWorks,
  forceFinancing,
  inputsToConfirm,
  retainedWorks,
  worksBreakdown,
  onWorksBreakdownChange,
  replacedWorksKey,
  surface,
  onScenarioSelect,
  heroCeiling,
  ceilingHypotheses,
  aiReviewProjections,
  aiReviewStatus,
  financingLoading,
  projectCost,
  financingDraft,
  onFinancingDraftChange,
  onFinancingResultChange,
  acquisitionCost,
  monthlyDebtService,
  rentalDraft,
  onRentalDraftChange,
}: {
  saleId: string;
  displaySale: AuctionSale;
  /** Les données de la vente sont ouvertes (offre Analyse, ou vente débloquée par le compte gratuit). */
  fullData: boolean;
  /** La lecture des pièces de la vente, telle que ce compte peut la lire. */
  reading: ReadingQueryArgs;
  /** Une ancre a demandé le bloc : il monte sans attendre le défilement. */
  forceWorks: boolean;
  forceFinancing: boolean;
  /** Conflit de valorisation ou caractéristiques du calcul bloquées par la relecture IA. */
  inputsToConfirm: boolean;
  retainedWorks: number | null;
  worksBreakdown: readonly WorksBreakdownItem[] | undefined;
  onWorksBreakdownChange: (items: WorksBreakdownItem[]) => void;
  replacedWorksKey?: CeilingWorksKey;
  surface: number | null;
  onScenarioSelect: (scenario: WorksScenarioKey | null) => void;
  heroCeiling: number | null;
  ceilingHypotheses: CeilingHypotheses;
  aiReviewProjections: readonly AiReviewProjectionReadModel[] | null;
  aiReviewStatus: AiReviewRequestStatus;
  /** Le compte et son profil sont en cours de lecture (le simulateur ne lit `initialDraft` qu'au montage). */
  financingLoading: boolean;
  projectCost: number | null;
  financingDraft: Partial<FinancingDraft> | null;
  onFinancingDraftChange: (draft: FinancingDraft) => void;
  onFinancingResultChange: (result: FinancingResult | null) => void;
  acquisitionCost: number | null;
  monthlyDebtService: number | null;
  rentalDraft: ListingRentalDraft | null;
  onRentalDraftChange: (draft: ListingRentalDraft) => void;
}) {
  // Sans mise à prix, pas d'enveloppe : elle serait celle d'une enchère à 0 €.
  const startingPrice = displaySale.starting_price_eur ?? 0;
  return (
    <>
      {fullData ? (
        <Fold
          id="works"
          title={WORKS_TITLE}
          summary={
            retainedWorks
              ? `Budget retenu : ${formatPrice(retainedWorks)}`
              : "Aucun budget travaux retenu"
          }
        >
          {inputsToConfirm ? (
            <div className={panelStyles.warning} role="status">
              <p>
                Les caractéristiques nécessaires au calcul restent à confirmer. Votre détail travaux
                peut être préparé, puis intégré au scénario après vérification.
              </p>
            </div>
          ) : null}
          <WhenNear force={forceWorks} placeholder="Chargement des travaux…">
            <ListingWorks
              sale={displaySale}
              reading={reading}
              estimatedBudget={retainedWorks}
              worksKey={ceilingHypotheses.works.key}
              worksBreakdown={worksBreakdown}
              onWorksBreakdownChange={onWorksBreakdownChange}
              replacedWorksKey={replacedWorksKey}
              surface={surface}
              onScenarioSelect={retainedWorks != null ? onScenarioSelect : undefined}
              maxWorks={
                heroCeiling != null && startingPrice > 0
                  ? maxWorksAtBid(ceilingHypotheses, startingPrice)
                  : null
              }
            />
          </WhenNear>
        </Fold>
      ) : (
        <ClosedForSaleBlock id="works" title={WORKS_TITLE} />
      )}
      <Fold
        id="financing"
        title="Financement et location"
        summary={
          monthlyDebtService != null
            ? `Mensualité estimée : ${formatPrice(monthlyDebtService)}${
                acquisitionCost != null
                  ? ` pour un projet de ${formatPrice(Math.round(acquisitionCost))}`
                  : ""
              }`
            : "Mensualité, apport et rendement, avec vos chiffres"
        }
      >
        {/* Le simulateur ne lit `initialDraft` qu'au montage : on attend le compte et son profil pour
            que l'apport du profil le préremplisse. */}
        {financingLoading ? (
          <p className="text-ink-soft">Chargement du financement…</p>
        ) : (
          <WhenNear force={forceFinancing} placeholder="Chargement du financement…">
            <FinancingSimulator
              sale={displaySale}
              aiReviewProjections={aiReviewProjections}
              aiReviewStatus={aiReviewStatus}
              projectPriceOverride={projectCost}
              initialDraft={financingDraft}
              onDraftChange={onFinancingDraftChange}
              onResultChange={onFinancingResultChange}
              initialInsuranceRate={0.3}
            />
          </WhenNear>
        )}
        <WhenNear force={forceFinancing} placeholder="Simulation locative…">
          <ListingRental
            saleId={saleId}
            acquisitionCost={acquisitionCost}
            monthlyDebtService={monthlyDebtService}
            initialDraft={rentalDraft}
            onDraftChange={onRentalDraftChange}
          />
        </WhenNear>
      </Fold>
    </>
  );
}

"use client";

import dynamic from "next/dynamic";
import type { ReactNode } from "react";
import { SaleProcedurePanel } from "@/components/SaleProcedurePanel";
import { BlockLoadBoundary } from "@/components/sale-detail/BlockLoadBoundary";
import { DetailPart, Fold, Folds } from "@/components/sale-detail/SaleDetailLayout";
import { partLabel } from "@/components/sale-detail/sale-detail-anchors";
import { SalePreparationSteps } from "@/components/sale-detail/SalePreparationSteps";
import { SalePreparationStepsForAccount } from "@/components/sale-detail/SalePreparationStepsForAccount";
import { VisitChecklist } from "@/components/sale-detail/VisitChecklist";
import {
  VisitChecklistForAccount,
  visitChecksEntitled,
} from "@/components/sale-detail/VisitChecklistForAccount";
import { ListingPracticalDetails } from "@/components/sale-detail/SaleListing";
import { LawyerSection } from "@/components/sale-detail/SaleDetailSections";
import panelStyles from "@/components/sale-detail/SaleDetailPanels.module.css";
import { hasSupabaseAuthHint } from "@/integrations/supabase/lazy";
import type { AiReviewProjectionReadModel, AiReviewRequestStatus } from "@/lib/ai-review-guard";
import { listingSaleStatus, propertyTypeToConfirm } from "@/lib/listing-evidence";
import type { SaleAccessMode } from "@/lib/query-keys";
import { getSaleProcedure } from "@/lib/sale-procedure";
import type { SaleUnlockStatus } from "@/lib/sale-unlocks";
import type { ReportSimulation } from "@/lib/report-simulation";
import type { AuctionSale } from "@/lib/types";
import type { WorksBreakdownItem } from "@/lib/works-breakdown";

const PropertyReportActions = dynamic(
  () => import("@/components/PropertyReportActions").then((module) => module.PropertyReportActions),
  {
    loading: () => (
      <p className="mt-3 text-sm text-muted-foreground">Chargement des actions du rapport…</p>
    ),
  },
);
// « Mes questions pour l'avocat » (n° 92) : chargé à la demande, avec le repérage des points ouverts.
const LawyerQuestions = dynamic(
  () => import("@/components/sale-detail/LawyerQuestions").then((module) => module.LawyerQuestions),
  { loading: () => null },
);
// Calendrier de libération, tenue de la vente et frais préalables : un compte connecté seulement,
// chargés à la demande. Rien n'est réservé pendant le chargement : ces blocs ne s'affichent souvent
// pas (bien libre ou d'occupation inconnue, réponse de la tenue de la vente pas encore reçue), une
// place réservée ferait bouger la page dans ce cas.
const loadTribunalSaleSignedInBlocks = () =>
  import("@/components/sale-detail/TribunalSaleSignedInBlocks");
const TribunalSaleSignedInBlocks = dynamic(
  () => loadTribunalSaleSignedInBlocks().then((module) => module.TribunalSaleSignedInBlocks),
  { loading: () => null },
);
// Une session est stockée dans le navigateur : leur morceau se télécharge dès l'arrivée de celui
// des vues (préchargé pendant la lecture des droits), sans attendre l'affichage de la section. Un
// échec ici est sans conséquence : l'affichage refait la demande et a sa propre limite d'erreur.
if (hasSupabaseAuthHint()) void loadTribunalSaleSignedInBlocks().catch(() => undefined);

const REPORT_TITLE = "Conserver votre analyse";

/**
 * Partie « L’audience » de la fiche (« La séance », « L’échéance ») : les étapes de la vente, les rendez-vous, « Mon dossier » (compte
 * connecté), puis, repliés, la liste pour la visite, le calendrier de libération, la tenue de la vente
 * et les frais préalables (tribunal), les questions pour l'avocat et les conditions ; enfin l'avocat et
 * le rapport.
 */
export function SaleDetailStepsSection({
  saleId,
  displaySale,
  access,
  unlockStatus,
  fullData,
  publicDemo,
  userId,
  isTribunalSale,
  dateBlocked,
  aiReviewProjections,
  aiReviewStatus,
  ceiling,
  fileCard,
  reportAvailable,
  surfaceEnteredByUser,
  reportSimulation,
  worksBreakdown,
  onWorksPostAdd,
}: {
  saleId: string;
  displaySale: AuctionSale;
  access: SaleAccessMode;
  /** L'état du déblocage de la vente pour le compte, tel que la fiche l'a lu ; `null` : pas lu. */
  unlockStatus: SaleUnlockStatus | null;
  fullData: boolean;
  publicDemo: boolean;
  userId: string | undefined;
  isTribunalSale: boolean;
  dateBlocked: boolean;
  aiReviewProjections: readonly AiReviewProjectionReadModel[] | null;
  aiReviewStatus: AiReviewRequestStatus;
  /** Le plafond de la vente, cible de l'étape « Fixer votre enchère plafond » ; `null` sans plafond. */
  ceiling: { href: string; term: string } | null;
  /** « Mon dossier », à l'ancre `#mon-dossier`, pour un compte connecté ; `null` sinon. */
  fileCard: ReactNode;
  /**
   * « Conserver votre analyse » : offre Analyse ou vente débloquée, plafond ouvert et sans conflit de
   * valorisation.
   */
  reportAvailable: boolean;
  surfaceEnteredByUser: boolean;
  reportSimulation: ReportSimulation | undefined;
  /** Le détail des travaux, que « Ma liste pour la visite » complète d'un poste vide. */
  worksBreakdown: readonly WorksBreakdownItem[] | undefined;
  onWorksPostAdd: (items: WorksBreakdownItem[]) => void;
}) {
  const { legalFramework, venueType } = getSaleProcedure(displaySale);
  const visitChecklistProps = {
    sale: displaySale,
    ceiling,
    dateBlocked,
    typeToConfirm: propertyTypeToConfirm(displaySale, aiReviewProjections, aiReviewStatus),
    worksPanel: fullData,
    worksBreakdown,
    onWorksPostAdd,
  };
  return (
    <DetailPart id="demarches" title={partLabel("demarches", venueType)}>
      {/* La liste lit les étapes faites dans « Mon dossier » : seulement quand la fiche le montre. */}
      {fileCard != null ? (
        <SalePreparationStepsForAccount
          saleId={saleId}
          sale={displaySale}
          ceiling={ceiling}
          dateBlocked={dateBlocked}
        />
      ) : (
        <SalePreparationSteps sale={displaySale} ceiling={ceiling} dateBlocked={dateBlocked} />
      )}
      <ListingPracticalDetails
        sale={displaySale}
        aiReviewProjections={aiReviewProjections}
        aiReviewStatus={aiReviewStatus}
      />
      {fileCard}
      <Folds>
        {/* Les réponses « Vu » / « Pas pu voir » vont sur le favori du compte : seulement quand la fiche
            montre « Mon dossier ». Un visiteur lit la fiche en accès `analysis` : le droit se lit donc
            ici, avec le compte. */}
        {fileCard != null ? (
          <VisitChecklistForAccount
            saleId={saleId}
            entitled={visitChecksEntitled(access, unlockStatus)}
            {...visitChecklistProps}
          />
        ) : (
          <VisitChecklist {...visitChecklistProps} />
        )}
        {isTribunalSale && userId && !publicDemo && !listingSaleStatus(displaySale) ? (
          <BlockLoadBoundary
            titles={[
              "Le calendrier de libération",
              "La vente aura-t-elle vraiment lieu ?",
              "Les frais préalables",
            ]}
          >
            <TribunalSaleSignedInBlocks
              saleId={saleId}
              occupancyStatus={displaySale.occupancy_status}
              saleDate={dateBlocked ? null : displaySale.sale_date}
              legalFramework={legalFramework}
              access={access}
              userId={userId}
            />
          </BlockLoadBoundary>
        ) : null}
        {fullData && isTribunalSale && userId && !publicDemo && !listingSaleStatus(displaySale) ? (
          <BlockLoadBoundary titles={["Mes questions pour l’avocat"]}>
            <LawyerQuestions saleId={saleId} access={access} userKey={userId} />
          </BlockLoadBoundary>
        ) : null}
        <Fold title="Les conditions de la vente" summary="Participation, garantie, paiement">
          <SaleProcedurePanel sale={displaySale} />
        </Fold>
      </Folds>
      <LawyerSection sale={displaySale} />
      {reportAvailable ? (
        <section
          id="rapport"
          aria-label="Sauvegarde et export du rapport"
          className={panelStyles.reportActions}
        >
          <h3 className="title-row">{REPORT_TITLE}</h3>
          <p>Sauvegardez le dossier ou exportez le rapport avec le scénario courant.</p>
          {surfaceEnteredByUser ? (
            <p data-testid="report-entered-surface">
              Le rapport reprend les seules données de l’annonce : un plafond calculé avec la
              surface saisie par vous n’y figure pas.
            </p>
          ) : null}
          <BlockLoadBoundary titles={[REPORT_TITLE]}>
            <PropertyReportActions
              saleId={saleId}
              simulation={reportSimulation}
              requireSimulation
              unlockedSale={access !== "analysis"}
            />
          </BlockLoadBoundary>
        </section>
      ) : null}
    </DetailPart>
  );
}

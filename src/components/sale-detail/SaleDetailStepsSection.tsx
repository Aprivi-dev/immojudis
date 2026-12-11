"use client";

import dynamic from "next/dynamic";
import type { ReactNode } from "react";
import { SaleProcedurePanel } from "@/components/SaleProcedurePanel";
import { BlockLoadBoundary } from "@/components/sale-detail/BlockLoadBoundary";
import { DetailSection } from "@/components/sale-detail/SaleDetailLayout";
import { SaleTimeline } from "@/components/sale-detail/SaleTimeline";
import { ListingPracticalDetails } from "@/components/sale-detail/SaleListing";
import { LawyerSection } from "@/components/sale-detail/SaleDetailSections";
import panelStyles from "@/components/sale-detail/SaleDetailPanels.module.css";
import { hasSupabaseAuthHint } from "@/integrations/supabase/lazy";
import type { AiReviewProjectionReadModel, AiReviewRequestStatus } from "@/lib/ai-review-guard";
import { listingSaleStatus } from "@/lib/listing-evidence";
import type { SaleAccessMode } from "@/lib/query-keys";
import { getSaleProcedure } from "@/lib/sale-procedure";
import type { ReportSimulation } from "@/lib/report-simulation";
import type { AuctionSale } from "@/lib/types";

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
 * Section 07 de la fiche, « Démarches » : guide de première vente (ventes au tribunal), déroulé de
 * la vente, prochaines étapes, informations pratiques, calendrier de libération, tenue de la vente et
 * frais préalables (ventes au tribunal), « Mon dossier » (compte connecté), avocat, conditions de la
 * vente et rapport.
 */
export function SaleDetailStepsSection({
  saleId,
  displaySale,
  access,
  fullData,
  publicDemo,
  userId,
  isTribunalSale,
  priceBlocked,
  dateBlocked,
  aiReviewProjections,
  aiReviewStatus,
  firstAuctionGuide,
  fileCard,
  participationOpen,
  onParticipationToggle,
  reportAvailable,
  surfaceEnteredByUser,
  reportSimulation,
}: {
  saleId: string;
  displaySale: AuctionSale;
  access: SaleAccessMode;
  fullData: boolean;
  publicDemo: boolean;
  userId: string | undefined;
  isTribunalSale: boolean;
  priceBlocked: boolean;
  dateBlocked: boolean;
  aiReviewProjections: readonly AiReviewProjectionReadModel[] | null;
  aiReviewStatus: AiReviewRequestStatus;
  /** Guide de première vente, ou le bouton qui le réaffiche une fois masqué ; `null` sans guide. */
  firstAuctionGuide: ReactNode;
  /** « Mon dossier », à l'ancre `#mon-dossier`, pour un compte connecté ; `null` sinon. */
  fileCard: ReactNode;
  participationOpen: boolean;
  onParticipationToggle: () => void;
  /**
   * « Conserver votre analyse » : offre Analyse ou vente débloquée, plafond ouvert et sans conflit de
   * valorisation.
   */
  reportAvailable: boolean;
  surfaceEnteredByUser: boolean;
  reportSimulation: ReportSimulation | undefined;
}) {
  const legalFramework = getSaleProcedure(displaySale).legalFramework;
  return (
    <DetailSection id="demarches">
      {firstAuctionGuide}
      <SaleTimeline sale={displaySale} priceBlocked={priceBlocked} dateBlocked={dateBlocked} />
      <div className={panelStyles.steps}>
        <h3>Vos prochaines étapes</h3>
        <ol>
          <li>Consulter les conditions et les pièces officielles.</li>
          <li>Confirmer les visites et les modalités de participation.</li>
          <li>
            {isTribunalSale
              ? "Choisir un avocat compétent avant de préparer une enchère."
              : "Contacter l’organisateur pour préparer votre dossier."}
          </li>
        </ol>
      </div>
      <div className={panelStyles.practical}>
        <ListingPracticalDetails
          sale={displaySale}
          aiReviewProjections={aiReviewProjections}
          aiReviewStatus={aiReviewStatus}
        />
      </div>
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
      {fileCard}
      <LawyerSection sale={displaySale} />
      {fullData && isTribunalSale && userId && !publicDemo && !listingSaleStatus(displaySale) ? (
        <BlockLoadBoundary titles={["Mes questions pour l’avocat"]}>
          <LawyerQuestions saleId={saleId} access={access} userKey={userId} />
        </BlockLoadBoundary>
      ) : null}
      <details className={panelStyles.disclosure} open={participationOpen}>
        <summary
          onClick={(event) => {
            event.preventDefault();
            onParticipationToggle();
          }}
        >
          Voir toutes les conditions de la vente
        </summary>
        <SaleProcedurePanel sale={displaySale} />
      </details>
      {reportAvailable ? (
        <section
          id="rapport"
          aria-label="Sauvegarde et export du rapport"
          className={panelStyles.reportActions}
        >
          <h3>{REPORT_TITLE}</h3>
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
              compact
              simulation={reportSimulation}
              requireSimulation
              unlockedSale={access !== "analysis"}
            />
          </BlockLoadBoundary>
        </section>
      ) : null}
    </DetailSection>
  );
}

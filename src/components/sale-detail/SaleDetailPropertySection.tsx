"use client";

import dynamic from "next/dynamic";
import {
  FIRST_AUCTION_GUIDE_TITLE_ID,
  type useFirstAuctionGuide,
} from "@/components/sale-detail/FirstAuctionGuide";
import { DocumentReadingHighlights } from "@/components/sale-detail/DocumentReadingSection";
import { ListingCharacteristics } from "@/components/sale-detail/ListingCharacteristics";
import { ListingChecks, ListingPreparation } from "@/components/sale-detail/ListingPreparation";
import { PepiteSignupLink } from "@/components/sale-detail/PepiteSignupLink";
import { PepiteViewTracker } from "@/components/sale-detail/PepiteViewTracker";
import { DetailSection } from "@/components/sale-detail/SaleDetailLayout";
import { ListingDescription, ListingLocation } from "@/components/sale-detail/SaleListing";
import overviewStyles from "@/components/sale-detail/SaleOverview.module.css";
import { UnlockCallToAction } from "@/components/sale-detail/UnlockCallToAction";
import type { AiReviewProjectionReadModel, AiReviewRequestStatus } from "@/lib/ai-review-guard";
import type { FactReliabilityMap } from "@/lib/fact-reliability";
import { listingSaleStatus } from "@/lib/listing-evidence";
import type { SaleAccessMode } from "@/lib/query-keys";
import { pointsToVerify } from "@/lib/search/points-to-verify";
import type { PepitePayload } from "@/lib/sale-pepite-view";
import type { AuctionSale } from "@/lib/types";

// Bloc « Pourquoi cette pépite » : chargé à la demande, seule une pépite l'affiche.
const PepiteBlock = dynamic(
  () => import("@/components/sale-detail/PepiteBlock").then((module) => module.PepiteBlock),
  { loading: () => null },
);

/**
 * Section 01 de la fiche, « Le bien » : le repère « Pépite », les caractéristiques, la description,
 * les points de la lecture des pièces, les points à vérifier, la préparation et la localisation.
 */
export function SaleDetailPropertySection({
  saleId,
  displaySale,
  access,
  fullData,
  publicDemo,
  userId,
  authLoading,
  pepite,
  signupHref,
  heroCeiling,
  startingPrice,
  isTribunalSale,
  preparation,
  factReliabilities,
  aiReviewProjections,
  aiReviewStatus,
  guide,
}: {
  saleId: string;
  displaySale: AuctionSale;
  access: SaleAccessMode;
  /** Les données de la vente sont ouvertes (offre Analyse, ou vente débloquée par le compte gratuit). */
  fullData: boolean;
  publicDemo: boolean;
  userId: string | undefined;
  authLoading: boolean;
  pepite: PepitePayload | null;
  /** Inscription d'un visiteur sans compte : l'action du bloc « Pépite » verrouillé y mène. */
  signupHref: string | null;
  heroCeiling: number | null;
  startingPrice: number | null;
  isTribunalSale: boolean;
  /** Action principale du bloc « À vérifier » (calcul du plafond, sinon rendez-vous du dossier). */
  preparation: { href: string; label: string };
  factReliabilities: FactReliabilityMap | null;
  aiReviewProjections: readonly AiReviewProjectionReadModel[] | null;
  aiReviewStatus: AiReviewRequestStatus;
  /** Guide de première vente : le lien « Réafficher » le rouvre quand il a été masqué. */
  guide: ReturnType<typeof useFirstAuctionGuide>;
}) {
  const startingPriceSignal =
    isTribunalSale && startingPrice != null && !listingSaleStatus(displaySale)
      ? {
          title: "La mise à prix est un prix de départ",
          text: "Les enchères partent de ce montant : le prix final dépendra des enchères.",
          todo: "fixez votre plafond avant l’audience.",
        }
      : null;

  return (
    <DetailSection id="bien">
      {pepite ? (
        <div>
          <PepiteViewTracker payload={pepite} saleId={saleId} />
          <PepiteBlock
            className="w-full"
            payload={pepite}
            saleId={saleId}
            userCeilingEur={heroCeiling}
            visitor={!authLoading && !userId}
            lockedAction={
              signupHref ? (
                <PepiteSignupLink href={signupHref} />
              ) : (
                <UnlockCallToAction
                  offerLabel="Découvrir l’offre Analyse"
                  primaryClassName="font-semibold text-gold-text underline underline-offset-4"
                />
              )
            }
          />
        </div>
      ) : null}
      <ListingCharacteristics sale={displaySale} />
      <ListingDescription
        sale={displaySale}
        aiReviewProjections={aiReviewProjections}
        aiReviewStatus={aiReviewStatus}
      />
      <DocumentReadingHighlights
        saleId={saleId}
        enabled={!publicDemo && !authLoading && Boolean(userId)}
        access={access}
        userKey={userId}
      />
      <ListingChecks
        sale={displaySale}
        points={pointsToVerify(displaySale, { occupancyVisible: true })}
        showRisks={fullData}
        saleId={saleId}
        ownerId={userId ?? "guest-demo"}
        preparation={preparation}
        startingPriceSignal={startingPriceSignal}
        factReliabilities={factReliabilities}
        aiReviewProjections={aiReviewProjections}
        aiReviewStatus={aiReviewStatus}
      />
      <ListingPreparation
        sale={displaySale}
        publicDemo={publicDemo}
        factReliabilities={factReliabilities}
        aiReviewProjections={aiReviewProjections}
        aiReviewStatus={aiReviewStatus}
        compactSources
      />
      <ListingLocation
        sale={displaySale}
        aiReviewProjections={aiReviewProjections}
        aiReviewStatus={aiReviewStatus}
      />
      <p className={overviewStyles.footLine}>
        <a href="#quartier" className="font-semibold text-gold-text underline underline-offset-4">
          Marché locatif
        </a>
        {" · "}
        <a
          href="#urbanisme-risques"
          className="font-semibold text-gold-text underline underline-offset-4"
        >
          Urbanisme et risques de la commune
        </a>
        {isTribunalSale && guide.hidden ? (
          <>
            {" · "}
            <button
              type="button"
              className={overviewStyles.reshow}
              onClick={() => {
                guide.show();
                window.requestAnimationFrame(() => {
                  const title = document.getElementById(FIRST_AUCTION_GUIDE_TITLE_ID);
                  title?.scrollIntoView?.({ block: "center" });
                  title?.focus({ preventScroll: true });
                });
              }}
            >
              Réafficher le guide de première vente
            </button>
          </>
        ) : null}
      </p>
    </DetailSection>
  );
}

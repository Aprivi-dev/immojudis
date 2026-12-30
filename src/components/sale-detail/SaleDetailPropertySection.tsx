"use client";

import dynamic from "next/dynamic";
import { DocumentReadingHighlights } from "@/components/sale-detail/DocumentReadingSection";
import { ListingCharacteristics } from "@/components/sale-detail/ListingCharacteristics";
import { ListingPreparation } from "@/components/sale-detail/ListingPreparation";
import { PepiteSignupLink } from "@/components/sale-detail/PepiteSignupLink";
import { PepiteViewTracker } from "@/components/sale-detail/PepiteViewTracker";
import { DetailPart } from "@/components/sale-detail/SaleDetailLayout";
import { ListingDescription, ListingLocation } from "@/components/sale-detail/SaleListing";
import { ClosedForSale } from "@/components/sale-detail/UnlockCallToAction";
import type { AiReviewProjectionReadModel, AiReviewRequestStatus } from "@/lib/ai-review-guard";
import type { FactReliabilityMap } from "@/lib/fact-reliability";
import type { SaleAccessMode } from "@/lib/query-keys";
import type { PepitePayload } from "@/lib/sale-pepite-view";
import type { AuctionSale } from "@/lib/types";

// Bloc « Pourquoi cette pépite » : chargé à la demande, seule une pépite l'affiche.
const PepiteBlock = dynamic(
  () => import("@/components/sale-detail/PepiteBlock").then((module) => module.PepiteBlock),
  { loading: () => null },
);

/**
 * Partie « Le bien » de la fiche : le repère « Pépite », les caractéristiques, la description, les
 * points de la lecture des pièces, l'origine des informations et la localisation.
 */
export function SaleDetailPropertySection({
  saleId,
  displaySale,
  access,
  publicDemo,
  userId,
  authLoading,
  pepite,
  signupHref,
  heroCeiling,
  factReliabilities,
  aiReviewProjections,
  aiReviewStatus,
}: {
  saleId: string;
  displaySale: AuctionSale;
  access: SaleAccessMode;
  publicDemo: boolean;
  userId: string | undefined;
  authLoading: boolean;
  pepite: PepitePayload | null;
  /** Inscription d'un visiteur sans compte : l'action du bloc « Pépite » verrouillé y mène. */
  signupHref: string | null;
  heroCeiling: number | null;
  factReliabilities: FactReliabilityMap | null;
  aiReviewProjections: readonly AiReviewProjectionReadModel[] | null;
  aiReviewStatus: AiReviewRequestStatus;
}) {
  return (
    <DetailPart id="bien" title="Le bien">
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
                <span>
                  <ClosedForSale />
                </span>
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
    </DetailPart>
  );
}

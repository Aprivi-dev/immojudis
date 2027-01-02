"use client";

import Link from "next/link";
import { ExcludedPointsReviewLazy } from "@/components/sale-detail/ExcludedPointsReviewLazy";
import { ListingChecks } from "@/components/sale-detail/ListingPreparation";
import layoutStyles from "@/components/sale-detail/SaleDetailLayout.module.css";
import {
  getAiReviewFieldResult,
  type AiReviewFieldKey,
  type AiReviewProjectionReadModel,
  type AiReviewRequestStatus,
} from "@/lib/ai-review-guard";
import { contactReportPath } from "@/lib/contact-message";
import type { DocumentFinding } from "@/lib/document-findings";
import type { FactReliabilityMap } from "@/lib/fact-reliability";
import type { SaleAccessMode } from "@/lib/query-keys";
import { SALE_DATA_RELIABILITY_NOTE } from "@/lib/sale-data-reliability";
import { saleSourceLinks } from "@/lib/sale-source-links";
import { pointsToVerify } from "@/lib/search/points-to-verify";
import type { AuctionSale } from "@/lib/types";

const LINK =
  "inline-flex min-h-11 items-center font-semibold text-gold-text underline underline-offset-4";

/**
 * Première partie de la fiche : les points à vérifier, le bilan « Mes points à
 * écarter » du compte, puis ce que valent les données et l'annonce d'origine.
 */
export function SaleDetailChecksSection({
  saleId,
  displaySale,
  access,
  findings,
  publicDemo,
  userId,
  factReliabilities,
  aiReviewProjections,
  aiReviewStatus,
}: {
  saleId: string;
  displaySale: AuctionSale;
  access: SaleAccessMode;
  /** Les constats de la lecture des pièces. */
  findings?: readonly DocumentFinding[];
  publicDemo: boolean;
  userId: string | undefined;
  factReliabilities: FactReliabilityMap | null;
  aiReviewProjections: readonly AiReviewProjectionReadModel[] | null;
  aiReviewStatus: AiReviewRequestStatus;
}) {
  const blocked = (fieldKey: AiReviewFieldKey) =>
    getAiReviewFieldResult(aiReviewProjections, fieldKey, aiReviewStatus).blocked;
  const sourceLink = saleSourceLinks(displaySale)[0];
  return (
    <ListingChecks
      sale={displaySale}
      points={pointsToVerify(displaySale, { occupancyVisible: true })}
      access={access}
      findings={findings}
      saleId={saleId}
      ownerId={userId ?? "guest-demo"}
      factReliabilities={factReliabilities}
      aiReviewProjections={aiReviewProjections}
      aiReviewStatus={aiReviewStatus}
    >
      <ExcludedPointsReviewLazy
        access={access}
        publicDemo={publicDemo}
        userId={userId}
        sale={displaySale}
        dateBlocked={blocked("sale.sale_date")}
        occupancyBlocked={blocked("property.occupancy_status")}
      />
      <div className={`-mt-5 ${layoutStyles.fineprint}`}>
        <p>{SALE_DATA_RELIABILITY_NOTE}</p>
        <p className="mt-1 flex flex-wrap gap-x-6">
          {sourceLink ? (
            <a href={sourceLink.href} target="_blank" rel="noopener noreferrer" className={LINK}>
              Source originale · {sourceLink.label}
              <span className="sr-only"> (nouvel onglet)</span>
            </a>
          ) : null}
          <Link href={contactReportPath(saleId)} className={LINK}>
            Signaler une erreur sur cette fiche
          </Link>
          <Link href={contactReportPath(saleId, "plafond")} className={LINK}>
            Signaler une erreur sur le plafond
          </Link>
        </p>
      </div>
    </ListingChecks>
  );
}

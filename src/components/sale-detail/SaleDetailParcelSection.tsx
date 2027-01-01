"use client";

import dynamic from "next/dynamic";
import { DetailPart, WhenNear } from "@/components/sale-detail/SaleDetailLayout";
import { ClosedForSale } from "@/components/sale-detail/UnlockCallToAction";
import {
  keepAnchorAfterLateContent,
  partTitleId,
} from "@/components/sale-detail/sale-detail-anchors";
import type { SaleAccessMode } from "@/lib/query-keys";
import type { AuctionSale } from "@/lib/types";

// Chargés à la demande : ni leur JavaScript ni leur lecture ne partent avant que la partie approche de l'écran.
const ParcelSummary = dynamic(() =>
  import("@/components/sale-detail/ParcelSummary").then((module) => module.ParcelSummary),
);
const ExampleParcelSummary = dynamic(() =>
  import("@/components/sale-detail/ParcelSummary").then((module) => module.ExampleParcelSummary),
);

/** Place réservée jusqu'à la réponse, en pixels ; le contenu lu prend ensuite sa vraie hauteur. */
const LOADING_HEIGHT = 360;

/** Partie « La parcelle » : ce qui est vendu, ce que dit le plan d'urbanisme, ce qu'il faut regarder à la visite. */
export function SaleDetailParcelSection({
  sale,
  access,
  fullData,
  publicDemo,
  userId,
  enabled,
  force,
}: {
  sale: AuctionSale;
  access: SaleAccessMode;
  /** Les données de la vente sont ouvertes (offre Analyse, ou vente débloquée par le compte gratuit). */
  fullData: boolean;
  publicDemo: boolean;
  userId: string | undefined;
  /** Le compte peut lire le résumé : sans ce droit, aucune requête ne part. */
  enabled: boolean;
  /** Une ancre a demandé la partie : son contenu monte sans attendre le défilement. */
  force: boolean;
}) {
  return (
    <DetailPart id="parcelle" title="La parcelle">
      {fullData ? (
        <div ref={keepAnchorAfterLateContent}>
          <WhenNear force={force} placeholder="La parcelle…" minHeight={LOADING_HEIGHT}>
            {publicDemo ? (
              <ExampleParcelSummary sale={sale} />
            ) : (
              <ParcelSummary
                saleId={sale.id}
                access={access}
                userId={userId}
                enabled={enabled}
                loadingHeight={LOADING_HEIGHT}
              />
            )}
          </WhenNear>
        </div>
      ) : (
        <div className="max-w-[78ch]">
          <p>
            Quelle parcelle est vendue, ce que le plan d’urbanisme permet, ce que disent les cartes
            de risques et ce qu’il faut regarder à la visite.
          </p>
          <p className="mt-2 text-note text-ink-soft">
            <ClosedForSale describedBy={partTitleId("parcelle")} />
          </p>
        </div>
      )}
    </DetailPart>
  );
}

"use client";

import { Fold } from "@/components/sale-detail/SaleDetailLayout";
import { MarketEvidence, marketSampleLabel } from "@/components/sale-detail/SaleDetailMarket";
import { RentalMarketBlockLazy } from "@/components/sale-detail/RentalMarketBlockLazy";
import layoutStyles from "@/components/sale-detail/SaleDetailLayout.module.css";
import { MARKET_GAP_BAND_LABELS } from "@/lib/market-gap-band";
import type { HousingTension } from "@/lib/housing-tension";
import type { MarketEstimate } from "@/lib/market.server";
import type { RentReference } from "@/lib/rent-reference";
import { getSaleSurface } from "@/lib/surface";
import type { AuctionSale } from "@/lib/types";

/** « Ventes comparables et loyers » du dossier, repliés ; rien quand ce compte n'a ni l'un ni l'autre. */
export function SaleDetailMarketSection({
  displaySale,
  fullData,
  detailedMarketEstimate,
  marketComputedAt,
  marketLoading,
  marketActionable,
  partialRights,
  yieldHidden,
  ceilingOpen,
  startingPrice,
  rentReference,
  housingTension,
}: {
  displaySale: AuctionSale;
  /** Les données de la vente sont ouvertes (offre Analyse, ou vente débloquée par le compte gratuit). */
  fullData: boolean;
  detailedMarketEstimate: MarketEstimate | null;
  marketComputedAt: string | null;
  marketLoading: boolean;
  marketActionable: boolean;
  /** L'annonce mentionne un droit partiel : la vente n'est pas estimée. */
  partialRights: boolean;
  /** On ne sait pas si l'annonce mentionne un droit partiel : pas de rendement, sans motif. */
  yieldHidden: boolean;
  ceilingOpen: boolean;
  startingPrice: number | null;
  rentReference: RentReference | null;
  housingTension: HousingTension | null;
}) {
  const rental = Boolean(rentReference?.source.startsWith("anil_") || housingTension);
  if (!fullData && !rental) return null;
  return (
    <Fold
      id="marche"
      title={
        !fullData
          ? "Marché locatif"
          : rental
            ? "Ventes comparables et loyers"
            : "Ventes comparables"
      }
      summary={
        !fullData
          ? "Loyers d’annonce et tension du logement dans la commune"
          : marketLoading
            ? "Calcul en cours…"
            : partialRights
              ? `${MARKET_GAP_BAND_LABELS.partial_rights}.`
              : detailedMarketEstimate
                ? marketSampleLabel(detailedMarketEstimate)
                : "Références à compléter"
      }
    >
      {!fullData ? null : marketActionable || ceilingOpen ? (
        <MarketEvidence
          marketEstimate={detailedMarketEstimate}
          computedAt={marketComputedAt}
          marketLoading={marketLoading}
          partialRights={partialRights}
        />
      ) : (
        <p id="market" className={layoutStyles.fineprint}>
          {partialRights
            ? `${MARKET_GAP_BAND_LABELS.partial_rights}.`
            : "Références insuffisantes pour afficher une estimation exploitable sur cette vente."}
        </p>
      )}
      {rental ? (
        // L'ancre `#quartier` des anciens liens mène au marché locatif.
        <div id="quartier">
          <RentalMarketBlockLazy
            sale={displaySale}
            startingPriceEur={startingPrice}
            surface={getSaleSurface(displaySale)}
            reference={rentReference}
            tension={housingTension}
            partialRights={partialRights}
            yieldHidden={yieldHidden}
          />
        </div>
      ) : null}
    </Fold>
  );
}

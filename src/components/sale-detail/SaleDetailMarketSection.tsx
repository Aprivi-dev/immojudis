"use client";

import dynamic from "next/dynamic";
import { DetailSection, Fold, WhenNear } from "@/components/sale-detail/SaleDetailLayout";
import { MarketEvidence, MarketSnapshot } from "@/components/sale-detail/SaleDetailMarket";
import { RentalMarketBlockLazy } from "@/components/sale-detail/RentalMarketBlockLazy";
import layoutStyles from "@/components/sale-detail/SaleDetailLayout.module.css";
import { ClosedForSaleBlock } from "@/components/sale-detail/UnlockCallToAction";
import { MARKET_GAP_BAND_LABELS } from "@/lib/market-gap-band";
import type { HousingTension } from "@/lib/housing-tension";
import type { MarketEstimate } from "@/lib/market.server";
import type { SaleAccessMode } from "@/lib/query-keys";
import type { RentReference } from "@/lib/rent-reference";
import { getSaleSurface } from "@/lib/surface";
import type { AuctionSale } from "@/lib/types";

const ListingStatistics = dynamic(
  () =>
    import("@/components/sale-detail/ListingStatistics").then((module) => module.ListingStatistics),
  {
    loading: () => (
      <p className="p-6 text-sm text-muted-foreground">Chargement des statistiques du tribunal…</p>
    ),
  },
);
/**
 * Section « Marché et comparables » de la fiche (étape « Le prix ») : marché, marché locatif, et les
 * statistiques du tribunal, repliées.
 */
export function SaleDetailMarketSection({
  sale,
  displaySale,
  access,
  fullData,
  publicDemo,
  force,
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
  statisticsAvailable,
  adjudicationStatisticsEnabled,
  propertyTypeVerified,
}: {
  sale: AuctionSale;
  displaySale: AuctionSale;
  access: SaleAccessMode;
  /** Les données de la vente sont ouvertes (offre Analyse, ou vente débloquée par le compte gratuit). */
  fullData: boolean;
  publicDemo: boolean;
  /** Une ancre a demandé la section : ses blocs lourds montent sans attendre le défilement. */
  force: boolean;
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
  statisticsAvailable: boolean;
  adjudicationStatisticsEnabled: boolean;
  propertyTypeVerified: boolean;
}) {
  return (
    <DetailSection id="marche">
      {fullData ? (
        <>
          <MarketSnapshot
            estimate={detailedMarketEstimate}
            computedAt={marketComputedAt}
            loading={marketLoading}
            partialRights={partialRights}
          />
          {marketActionable || ceilingOpen ? (
            <MarketEvidence
              marketEstimate={detailedMarketEstimate}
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
        </>
      ) : null}
      {/* L'ancre `#quartier` des anciens liens mène au marché locatif et au quartier. */}
      <div id="quartier" className="grid scroll-mt-2 gap-5">
        {rentReference?.source.startsWith("anil_") || housingTension ? (
          <RentalMarketBlockLazy
            sale={displaySale}
            startingPriceEur={startingPrice}
            surface={getSaleSurface(displaySale)}
            reference={rentReference}
            tension={housingTension}
            partialRights={partialRights}
            yieldHidden={yieldHidden}
          />
        ) : null}
      </div>
      {statisticsAvailable ? (
        fullData ? (
          <div className={layoutStyles.folds}>
            {/* L'ancre `#statistiques` existe avant le chargement du bloc : les ancres `stats-*`
                y mènent en attendant le leur (`revealAnchor` ouvre le pli), puis sur leur bloc
                une fois chargé (`keepAnchorAfterLateContent`, racine de `ListingStatistics`). */}
            <Fold id="statistiques" title="Les statistiques du tribunal">
              <WhenNear
                force={force}
                placeholder="Chargement des statistiques du tribunal…"
                minHeight={480}
              >
                <ListingStatistics
                  sale={sale}
                  premium={fullData && adjudicationStatisticsEnabled}
                  showUpcomingListings={access === "analysis"}
                  publicDemo={publicDemo}
                  propertyTypeVerified={propertyTypeVerified}
                />
              </WhenNear>
            </Fold>
          </div>
        ) : (
          <ClosedForSaleBlock title="Les statistiques du tribunal" />
        )
      ) : null}
    </DetailSection>
  );
}

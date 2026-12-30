"use client";

import dynamic from "next/dynamic";
import { useOutcomeGraphForecast } from "@/hooks/use-outcome-graph-forecast";
import { AuctionScenariosSection } from "@/components/sale-detail/AuctionScenariosSection";
import { Fold, WhenNear } from "@/components/sale-detail/SaleDetailLayout";
import { ClosedForSaleBlock } from "@/components/sale-detail/UnlockCallToAction";
import type { SaleAccessMode } from "@/lib/query-keys";
import type { AuctionSale } from "@/lib/types";

const ListingStatistics = dynamic(
  () =>
    import("@/components/sale-detail/ListingStatistics").then((module) => module.ListingStatistics),
  {
    loading: () => <p className="text-ink-soft">Chargement des statistiques du tribunal…</p>,
  },
);
const OutcomeForecast = dynamic(
  () => import("@/components/OutcomeForecast").then((module) => module.OutcomeForecast),
  { loading: () => null },
);

/**
 * « Les prix au tribunal » du dossier, repliés : scénarios d'enchères, perspective d'adjudication et
 * statistiques. Leurs requêtes ne partent qu'à l'ouverture (`WhenNear`).
 */
export function SaleDetailCourtSection({
  sale,
  displaySale,
  access,
  fullData,
  publicDemo,
  userId,
  statisticsAvailable,
  adjudicationStatisticsEnabled,
  propertyTypeVerified,
  forecastAvailable,
  force,
}: {
  sale: AuctionSale;
  displaySale: AuctionSale;
  access: SaleAccessMode;
  /** Les données de la vente sont ouvertes (offre Analyse, ou vente débloquée par le compte gratuit). */
  fullData: boolean;
  publicDemo: boolean;
  userId: string | undefined;
  /** Les statistiques des tribunaux sont ouvertes et la vente a lieu au tribunal. */
  statisticsAvailable: boolean;
  adjudicationStatisticsEnabled: boolean;
  propertyTypeVerified: boolean;
  /** Tribunal vérifié et données sans contradiction : une perspective peut être lue. */
  forecastAvailable: boolean;
  /** Une ancre a demandé le bloc : il monte sans attendre le défilement. */
  force: boolean;
}) {
  if (!fullData)
    return statisticsAvailable ? (
      <ClosedForSaleBlock id="statistiques" title="Les statistiques du tribunal" />
    ) : null;
  const forecastShown = forecastAvailable && !publicDemo;
  if (!statisticsAvailable && !forecastShown) return null;
  return (
    // L'ancre `#statistiques` existe avant le chargement du bloc : les ancres `stats-*` y mènent en
    // attendant le leur (`revealAnchor` ouvre le repli), puis sur leur bloc une fois chargé
    // (`keepAnchorAfterLateContent`, racine de `ListingStatistics`).
    <Fold
      id="statistiques"
      title="Les prix au tribunal"
      summary={
        statisticsAvailable
          ? "Scénarios d’enchères, prix d’adjudication constatés et calendrier du tribunal"
          : "Perspective d’adjudication"
      }
    >
      <WhenNear force={force} placeholder="Chargement des prix au tribunal…" minHeight={480}>
        {statisticsAvailable ? (
          <AuctionScenariosSection
            saleId={sale.id}
            enabled={!publicDemo}
            access={access}
            userKey={userId}
          />
        ) : null}
        {forecastShown ? (
          <AuctionForecast sale={displaySale} onlyBlock={!statisticsAvailable} />
        ) : null}
        {statisticsAvailable ? (
          <ListingStatistics
            sale={sale}
            premium={adjudicationStatisticsEnabled}
            showUpcomingListings={access === "analysis"}
            publicDemo={publicDemo}
            propertyTypeVerified={propertyTypeVerified}
          />
        ) : null}
      </WhenNear>
    </Fold>
  );
}

/** La perspective d'adjudication, quand le modèle en a une ; seule dans le repli, son absence se dit. */
function AuctionForecast({ sale, onlyBlock }: { sale: AuctionSale; onlyBlock: boolean }) {
  const forecastQuery = useOutcomeGraphForecast(sale.id);
  const ready = forecastQuery.data?.forecast.status === "ready";
  if (!ready && !onlyBlock) return null;
  return (
    <div id="tribunal-perspective">
      {ready ? (
        <OutcomeForecast forecastQuery={forecastQuery} />
      ) : (
        <p role="status" className="text-ink-soft">
          {forecastQuery.isPending
            ? "Chargement de la perspective d’adjudication…"
            : "Pas de perspective d’adjudication pour cette vente."}
        </p>
      )}
    </div>
  );
}

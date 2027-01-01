"use client";

import dynamic from "next/dynamic";
import { Fold, WhenNear } from "@/components/sale-detail/SaleDetailLayout";
import { EXAMPLE_COMMUNE_RISKS } from "@/lib/example-commune-risks";
import type { SaleAccessMode } from "@/lib/query-keys";
import { listingCoordinates } from "@/lib/sale-listing";
import type { AuctionSale } from "@/lib/types";

// Chargés à la demande, hors du JavaScript initial de la fiche : ces blocs sont repliés à l'arrivée.
const UrbanismeSection = dynamic(
  () =>
    import("@/components/sale-detail/UrbanismeSection").then((module) => module.UrbanismeSection),
  {
    loading: () => <p className="text-ink-soft">Chargement de l’urbanisme et du cadastre…</p>,
  },
);
const ListingEnvironmentalRisks = dynamic(() =>
  import("@/components/sale-detail/ListingEnvironmentalRisks").then(
    (module) => module.ListingEnvironmentalRisks,
  ),
);
const ListingWeatherHistory = dynamic(() =>
  import("@/components/sale-detail/ListingWeatherHistory").then(
    (module) => module.ListingWeatherHistory,
  ),
);

/** « Dossier complet du terrain » et « Risques de la commune » du dossier, repliés. */
export function SaleDetailLandSection({
  sale,
  displaySale,
  access,
  fullData,
  publicDemo,
  signedIn,
  authLoading,
  force,
  cityBlocked,
}: {
  sale: AuctionSale;
  displaySale: AuctionSale;
  access: SaleAccessMode;
  /** Les données de la vente sont ouvertes (offre Analyse, ou vente débloquée par le compte gratuit). */
  fullData: boolean;
  publicDemo: boolean;
  signedIn: boolean;
  authLoading: boolean;
  /** Une ancre a demandé la section : ses blocs lourds montent sans attendre le défilement. */
  force: boolean;
  cityBlocked: boolean;
}) {
  return (
    <>
      {/* L'ancre `#urbanism` existe avant le chargement du bloc, pour `revealAnchor`. */}
      <Fold
        id="urbanism"
        title={fullData ? "Dossier complet du terrain" : "Urbanisme et cadastre"}
        summary={
          fullData
            ? "Zonage, règles du PLU, servitudes, plan cadastral et sources"
            : "Parcelle, zonage, règles du PLU et risques liés au terrain"
        }
      >
        <WhenNear
          force={force}
          placeholder="Chargement de l’urbanisme et du cadastre…"
          minHeight={320}
        >
          <UrbanismeSection
            sale={displaySale}
            mapLocation={sale}
            loadStructuredUrbanism={fullData && !publicDemo && !authLoading && signedIn}
            // Interroger de nouveau les sources officielles reste à l'abonnement.
            officialLandRefresh={access === "analysis"}
          />
        </WhenNear>
      </Fold>
      <Fold
        id="risques-commune"
        title="Risques de la commune"
        summary="Risques naturels et technologiques, plans de prévention, arrêtés de catastrophe naturelle"
      >
        <WhenNear placeholder="Risques de la commune…">
          <ListingEnvironmentalRisks
            saleId={sale.id}
            demoProfile={publicDemo ? EXAMPLE_COMMUNE_RISKS : undefined}
            enabled={
              !cityBlocked &&
              Boolean(
                displaySale.city || displaySale.postal_code || listingCoordinates(displaySale),
              )
            }
          />
          {!publicDemo ? <ListingWeatherHistory saleId={sale.id} /> : null}
        </WhenNear>
      </Fold>
    </>
  );
}

"use client";

import { useLayoutEffect, useRef } from "react";
import { AudienceOutlookSection } from "@/components/sale-detail/AudienceOutlookSection";
import { ReleaseCalendarSection } from "@/components/sale-detail/ReleaseCalendarSection";
import type { SaleAccessMode } from "@/lib/query-keys";
import type { SaleLegalFramework } from "@/lib/types";

/**
 * Les blocs de la section « Démarches » réservés à un compte connecté, pour une vente au tribunal :
 * le calendrier de libération, puis la tenue de la vente et les frais préalables. Un module à part,
 * chargé à la demande par `SaleDetailStepsSection` : ces blocs (et les textes de loi de
 * `release-calendar.ts` et `audience-outlook.ts`) ne pèsent plus sur le JavaScript commun des fiches,
 * qu'un visiteur charge sans jamais les voir.
 *
 * Ne pas importer `ReleaseCalendarSection` ni `AudienceOutlookSection` ailleurs que d'ici dans le
 * code de la fiche : un import statique les ferait revenir dans le chunk partagé (voir
 * `scripts/check-build-budgets.mjs`).
 */
export function TribunalSaleSignedInBlocks({
  saleId,
  occupancyStatus,
  saleDate,
  legalFramework,
  access,
  userId,
}: {
  saleId: string;
  occupancyStatus: string | null;
  saleDate: string | null;
  legalFramework: SaleLegalFramework;
  access: SaleAccessMode;
  userId: string;
}) {
  const start = useRef<HTMLSpanElement>(null);
  // Chargés à la demande, ces blocs arrivent après la navigation, au-dessus de « Mon dossier », de
  // l'avocat et des conditions de la vente : une ancre de l'adresse déjà atteinte plus bas
  // (`#mon-dossier`…) serait repoussée hors de l'écran, et le navigateur ne compense pas (ce qu'il
  // garde en haut de l'écran est au-dessus des blocs). On y revient avant l'affichage.
  useLayoutEffect(() => {
    const anchor = window.location.hash.slice(1);
    const target = anchor ? document.getElementById(anchor) : null;
    const marker = start.current;
    if (!target || !marker) return;
    if (marker.compareDocumentPosition(target) & Node.DOCUMENT_POSITION_FOLLOWING) {
      target.scrollIntoView?.({ block: "start" });
    }
  }, []);
  return (
    <>
      <span ref={start} hidden />
      <ReleaseCalendarSection
        occupancyStatus={occupancyStatus}
        saleDate={saleDate}
        seizure={legalFramework === "judicial_seizure"}
        access={access}
      />
      <AudienceOutlookSection
        saleId={saleId}
        enabled
        legalFramework={legalFramework}
        access={access}
        userKey={userId}
      />
    </>
  );
}

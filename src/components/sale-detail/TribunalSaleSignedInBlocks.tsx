"use client";

import { AudienceOutlookSection } from "@/components/sale-detail/AudienceOutlookSection";
import { ReleaseCalendarSection } from "@/components/sale-detail/ReleaseCalendarSection";
import layoutStyles from "@/components/sale-detail/SaleDetailLayout.module.css";
import { keepAnchorAfterLateContent } from "@/components/sale-detail/sale-detail-anchors";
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
 * `scripts/check-build-budgets.mjs`) ; `sale-detail-page.client-imports.test.ts` le vérifie.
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
  return (
    // Chargés à la demande, ces blocs arrivent après la navigation, au-dessus de « Mon dossier »,
    // de l'avocat et des conditions de la vente ; la tenue de la vente arrive plus tard encore,
    // avec sa réponse. L'enveloppe ramène à l'ancre qu'ils repoussent ; elle reprend l'écart des
    // blocs de la section et disparaît quand aucun bloc ne s'affiche (bien libre, réponse pas
    // encore reçue).
    <div
      ref={keepAnchorAfterLateContent}
      className={`grid min-w-0 empty:hidden ${layoutStyles.sectionGroup}`}
    >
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
    </div>
  );
}

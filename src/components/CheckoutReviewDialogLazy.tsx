"use client";

import dynamic from "next/dynamic";

/**
 * Le récapitulatif avant paiement, chargé au clic sur le bouton de souscription : son code n'a pas à
 * peser sur le premier chargement de /offres, ni à être recopié dans chaque route qui montre
 * `BillingActions`. Ne pas importer `@/components/CheckoutReviewDialog` ailleurs que d'ici.
 */
export const CheckoutReviewDialog = dynamic(
  () => import("@/components/CheckoutReviewDialog").then((module) => module.CheckoutReviewDialog),
  {
    ssr: false,
    loading: () => (
      <p role="status" className="mt-2 text-xs text-muted-foreground">
        Ouverture du récapitulatif…
      </p>
    ),
  },
);

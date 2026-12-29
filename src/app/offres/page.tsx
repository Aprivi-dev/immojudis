import type { Metadata } from "next";
import { BreadcrumbJsonLd } from "@/components/BreadcrumbJsonLd";
import {
  offersPageDescription,
  SALE_UNLOCK_PRICE_CENTS,
  SALE_UNLOCK_PRICE_LABEL,
} from "@/lib/analysis-offer";
import { analysisCheckoutReadiness } from "@/lib/analysis-checkout-readiness";
import { openFeeRegimesFromEnv } from "@/lib/fee-regime.server";
import { pageMetadata } from "@/lib/page-metadata";
import { saleUnlockCheckoutReadiness } from "@/lib/sale-unlock-checkout-readiness";
import { offersFixedContent } from "./offers-fixed-content";
import { OffersPage } from "./offers-page";

/**
 * The subscription is open when `analysisCheckoutReadiness` says so: the same definition as the
 * checkout and `/api/billing/offer`.
 */
export function generateMetadata(): Metadata {
  const open = analysisCheckoutReadiness().open;
  return pageMetadata({
    path: "/offres",
    title: "Offres Découverte et Analyse",
    // Le terme du plafond suit l'interrupteur par régime (`CEILING_FEE_REGIMES_OPEN`).
    description: offersPageDescription({ open, regimes: openFeeRegimesFromEnv() }),
  });
}

export default function Page() {
  return (
    <>
      <BreadcrumbJsonLd trail={[{ name: "Offres", path: "/offres" }]} />
      <OffersPage
        content={offersFixedContent(openFeeRegimesFromEnv())}
        // La souscription ouverte ou non est connue du serveur (même définition que le checkout) :
        // « tarif prévu, pas encore souscriptible » figure dans le HTML, pas après un chargement.
        initialSubscriptionOpen={analysisCheckoutReadiness().open}
        // Le prix de l'achat à l'unité aussi, quand il est ouvert (identité légale comprise).
        initialSalePurchase={
          saleUnlockCheckoutReadiness().open
            ? { label: SALE_UNLOCK_PRICE_LABEL, amountCents: SALE_UNLOCK_PRICE_CENTS }
            : null
        }
      />
    </>
  );
}

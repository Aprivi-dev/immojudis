import { useBillingOffer, type SaleUnlockPurchase } from "@/hooks/use-billing-offer";
import { analysisOfferLabelAmountsCents, resolveAnalysisOfferLabel } from "@/lib/analysis-offer";

/**
 * Ce que la fiche peut proposer à un compte gratuit dont le déblocage a servi : l'abonnement (s'il se
 * souscrit) et l'achat de la vente à l'unité (s'il est ouvert). Une seule lecture de l'offre pour les
 * deux. `loading` tant que l'offre n'est pas lue : rien n'est promis avant. `error` : l'offre n'a pas
 * pu être lue ; rien n'est proposé, et rien ne dit non plus qu'elle est fermée.
 */
export type SaleUnlockPurchaseOfferState =
  | { status: "loading" }
  | { status: "error" }
  | {
      status: "ready";
      /** L'abonnement Analyse se souscrit vraiment. */
      analysisOpen: boolean;
      /** Libellé public de l'abonnement, « 59 € TTC / mois ». */
      analysisLabel: string;
      /** Prix mensuel lu dans ce libellé, en centimes ; `null` s'il ne s'y lit pas. */
      analysisCents: number | null;
      /** L'achat à l'unité ; `null` tant qu'il n'est pas ouvert. */
      purchase: SaleUnlockPurchase | null;
      /** `null` : inconnue, la fiche ne parle alors d'aucune déduction. */
      firstMonthDeductionCents: number | null;
    };

/** `enabled` : faux, l'offre n'est pas lue (l'état reste `loading`). */
export function useSaleUnlockPurchaseOffer(enabled = true): SaleUnlockPurchaseOfferState {
  const { offer } = useBillingOffer(enabled);
  if (offer.status === "loading") return { status: "loading" };
  if (offer.status === "error") return { status: "error" };
  const analysisLabel = offer.label ?? resolveAnalysisOfferLabel();
  return {
    status: "ready",
    analysisOpen: offer.open,
    analysisLabel,
    analysisCents: analysisOfferLabelAmountsCents(analysisLabel)[0] ?? null,
    purchase: offer.saleUnlock,
    firstMonthDeductionCents: offer.firstMonthDeductionCents,
  };
}

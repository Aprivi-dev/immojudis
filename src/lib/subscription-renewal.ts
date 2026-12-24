import { ANALYSIS_RECURRING_CURRENCY } from "@/lib/analysis-offer";
import { asRecordOrNull, numberValue, stringValue } from "@/lib/guards";
import type { SubscriptionRenewal } from "@/lib/plans";

type SubscriptionRow = {
  status: string;
  current_period_end: string | null;
  stripe_subscription_id: string | null;
  metadata: unknown;
};

/**
 * Ce que Stripe fera à la fin de la période en cours, d'après la dernière synchronisation
 * (`syncStripeSubscription`) : prélever de nouveau, et combien, ou s'arrêter. `null` dès que ce n'est
 * pas certain ; l'interface garde alors ses textes habituels :
 *
 * - paiement en retard, contesté, prélèvements suspendus : le statut n'est pas `active` ;
 * - accès sans abonnement Stripe, ou dont la date a été posée à la main (elle diffère de Stripe) ;
 * - résiliation programmée à une autre date que la fin de la période ;
 * - ligne synchronisée avant que `cancel_at` soit gardé : une résiliation a pu n'y laisser aucune
 *   trace. Le prochain événement Stripe de l'abonnement complète la ligne.
 */
export function subscriptionRenewal(row: SubscriptionRow): SubscriptionRenewal | null {
  const stripe = asRecordOrNull(row.metadata);
  if (!stripe || !row.stripe_subscription_id) return null;
  if (row.status !== "active" || stripe.stripe_status !== "active") return null;
  const periodEnd = instant(row.current_period_end);
  if (periodEnd === null || periodEnd !== instant(stripe.stripe_current_period_end)) return null;

  if (stripe.cancel_at_period_end === true || instant(stripe.cancel_at) === periodEnd) {
    return { kind: "ends" };
  }
  if (stripe.cancel_at_period_end !== false || stripe.cancel_at !== null) return null;
  const amountCents = numberValue(stripe.stripe_price_amount_cents);
  if (stripe.stripe_price_currency !== ANALYSIS_RECURRING_CURRENCY || !amountCents) return null;
  return { kind: "renews", amountCents };
}

function instant(value: unknown): number | null {
  const time = Date.parse(stringValue(value) ?? "");
  return Number.isFinite(time) ? time : null;
}

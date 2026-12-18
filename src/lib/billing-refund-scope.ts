import type Stripe from "stripe";
import {
  getStripe,
  invoicePaymentDesignatesCharge,
  isStripeMissingOrCancelled,
} from "@/lib/billing-stripe";

/**
 * Remboursement intégral ou litige perdu d'un paiement d'abonnement : quand l'accès Analyse est
 * coupé, et comment la résiliation qui suit est marquée chez Stripe pour ne pas être confirmée au
 * client comme une résiliation qu'il aurait demandée.
 */

/** Cumul des remboursements de la charge : seul un remboursement intégral peut couper l'accès. */
export function stripeRefundRequiresAccessRevocation(
  amount: number | null | undefined,
  amountRefunded: number | null | undefined,
): boolean {
  return Boolean(amount && amount > 0 && amountRefunded != null && amountRefunded >= amount);
}

/**
 * La charge a-t-elle réglé la dernière facture de l'abonnement ? `subscription` doit être lu avec
 * `expand: ["latest_invoice.payments"]` ; sinon la lecture est incomplète et l'erreur fait rejouer
 * l'événement. Une facture plus récente (renouvellement émis, impayé, facture à 0 €) répond non :
 * la période que la charge payait est close.
 */
export function chargePaysLatestInvoice(
  subscription: Pick<Stripe.Subscription, "id" | "latest_invoice">,
  charge: Pick<Stripe.Charge, "id" | "payment_intent">,
): boolean {
  const invoice = subscription.latest_invoice;
  if (!invoice) return false;
  if (typeof invoice === "string" || !invoice.payments) {
    throw new Error(
      `Stripe subscription ${subscription.id}: latest invoice payments not expanded.`,
    );
  }
  return invoice.payments.data.some(
    (payment) =>
      payment.status === "paid" && invoicePaymentDesignatesCharge(payment.payment, charge),
  );
}

/**
 * Le remboursement intégral de `charge` coupe-t-il l'abonnement Stripe `subscriptionId` du compte ?
 * Oui seulement si la charge a réglé sa dernière facture, relue chez Stripe (pas dans l'événement,
 * qui peut arriver après le renouvellement). Sinon (mois antérieur, ancien abonnement, ligne sans
 * abonnement Stripe, abonnement introuvable), rien n'est écrit : la trace est ce journal, sans
 * donnée personnelle. Une erreur de Stripe remonte et fait rejouer l'événement.
 */
export async function refundRevokesSubscription(
  subscriptionId: string | null | undefined,
  charge: Pick<Stripe.Charge, "id" | "payment_intent">,
): Promise<boolean> {
  const kept = (reason: string, log: (...data: unknown[]) => void = console.info) => {
    log("[billing] full refund outside the current subscription invoice: access kept", {
      charge: charge.id,
      subscription: subscriptionId ?? null,
      reason,
    });
    return false;
  };
  if (!subscriptionId) return kept("no_stripe_subscription");
  let subscription: Stripe.Subscription;
  try {
    subscription = await getStripe().subscriptions.retrieve(subscriptionId, {
      expand: ["latest_invoice.payments"],
    });
  } catch (error) {
    if (!isStripeMissingOrCancelled(error)) throw error;
    return kept("stripe_subscription_missing", console.warn);
  }
  return chargePaysLatestInvoice(subscription, charge) || kept("not_latest_invoice_payment");
}

/**
 * Motif posé dans `cancellation_details.comment` quand l'exploitant résilie pour un remboursement
 * ou un litige perdu. Stripe ne laisse pas fixer `cancellation_details.reason` : sans ce marqueur, la
 * résiliation se lirait comme une demande du client et lui serait confirmée à tort.
 */
export const REVOCATION_CANCELLATION_COMMENTS = {
  refund: "immojudis:revocation:refund",
  disputeLost: "immojudis:revocation:dispute_lost",
} as const;

export type RevocationReason = keyof typeof REVOCATION_CANCELLATION_COMMENTS;

export function isRevocationCancellation(comment: string | null | undefined): boolean {
  return Object.values(REVOCATION_CANCELLATION_COMMENTS).some((marker) => marker === comment);
}

/**
 * Résilie tout de suite l'abonnement Stripe, avec le motif de la coupure : le client n'est plus
 * prélevé, et les événements d'abonnement qui suivent rapportent un état résilié. Un abonnement
 * introuvable ou déjà résilié n'a plus rien à résilier.
 */
export async function cancelSubscriptionForRevocation(
  subscriptionId: string | null | undefined,
  reason: RevocationReason,
): Promise<void> {
  if (!subscriptionId) return;
  try {
    await getStripe().subscriptions.cancel(subscriptionId, {
      cancellation_details: { comment: REVOCATION_CANCELLATION_COMMENTS[reason] },
    });
  } catch (cancelError) {
    if (!isStripeMissingOrCancelled(cancelError)) throw cancelError;
  }
}

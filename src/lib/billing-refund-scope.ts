import "server-only";
import type Stripe from "stripe";
import {
  getStripe,
  invoicePaymentDesignatesCharge,
  invoicePaymentSettled,
  isStripeResourceMissing,
} from "@/lib/billing-stripe";

/**
 * Remboursement intégral ou litige perdu d'un paiement d'abonnement : quand l'accès Analyse est
 * coupé, et comment la résiliation qui suit est marquée chez Stripe pour ne pas être confirmée au
 * client comme une résiliation qu'il aurait demandée.
 */

/**
 * La charge a-t-elle réglé la dernière facture de l'abonnement ? `subscription` doit être lu avec
 * `expand: ["latest_invoice.payments"]` ; sinon la lecture est incomplète et l'erreur fait rejouer
 * l'événement, comme une liste de paiements tronquée qui ne contient pas la charge. Une facture plus
 * récente (renouvellement émis, impayé, facture à 0 €) répond non : la période que la charge payait
 * est close.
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
  const paid = invoice.payments.data.some(
    (payment) =>
      invoicePaymentSettled(payment) && invoicePaymentDesignatesCharge(payment.payment, charge),
  );
  if (!paid && invoice.payments.has_more) {
    throw new Error(`Stripe invoice ${invoice.id}: payments list truncated.`);
  }
  return paid;
}

/** Pourquoi un remboursement intégral laisse l'abonnement en place, et à quel niveau le journal le dit. */
const KEPT_REASON_LOG_LEVEL = {
  no_stripe_subscription: "info",
  stripe_subscription_missing: "warn",
  not_latest_invoice_payment: "info",
} as const;

type KeptReason = keyof typeof KEPT_REASON_LOG_LEVEL;

type RefundScope = { revokes: false } | { revokes: true; alreadyCancelled: boolean };

/**
 * Le remboursement intégral de `charge` coupe-t-il l'abonnement Stripe `subscriptionId` du compte ?
 * Oui seulement si la charge a réglé sa dernière facture, relue chez Stripe (pas dans l'événement,
 * qui peut arriver après le renouvellement) ; `alreadyCancelled` dit alors que l'abonnement est
 * terminé et que Stripe n'a plus rien à résilier. Sinon (mois antérieur, ancien abonnement, ligne sans abonnement Stripe, abonnement
 * introuvable), rien n'est écrit : la trace est ce journal, sans donnée personnelle. Une ligne qui
 * n'a pas encore son `stripe_subscription_id` (webhooks du checkout en retard) est donc ignorée, et
 * l'abonnement Stripe reste actif. Une erreur de Stripe remonte et fait rejouer l'événement.
 */
export async function refundRevokesSubscription(
  subscriptionId: string | null | undefined,
  charge: Pick<Stripe.Charge, "id" | "payment_intent">,
): Promise<RefundScope> {
  const kept = (reason: KeptReason): RefundScope => {
    console[KEPT_REASON_LOG_LEVEL[reason]](
      "[billing] full refund outside the current subscription invoice: access kept",
      { charge: charge.id, subscription: subscriptionId ?? null, reason },
    );
    return { revokes: false };
  };
  if (!subscriptionId) return kept("no_stripe_subscription");
  let subscription: Stripe.Subscription;
  try {
    subscription = await getStripe().subscriptions.retrieve(subscriptionId, {
      expand: ["latest_invoice.payments"],
    });
  } catch (error) {
    if (!isStripeResourceMissing(error)) throw error;
    return kept("stripe_subscription_missing");
  }
  if (!chargePaysLatestInvoice(subscription, charge)) return kept("not_latest_invoice_payment");
  return { revokes: true, alreadyCancelled: stripeSubscriptionTerminated(subscription.status) };
}

/**
 * L'abonnement Stripe est-il terminé ? `canceled` (résilié) et `incomplete_expired` (premier
 * paiement jamais confirmé) sont les deux statuts dont Stripe ne sort plus : rien n'y est à résilier.
 */
function stripeSubscriptionTerminated(status: Stripe.Subscription.Status): boolean {
  return status === "canceled" || status === "incomplete_expired";
}

/**
 * Motif posé dans `cancellation_details.comment` quand l'exploitant résilie pour un remboursement
 * ou un litige perdu. Stripe ne laisse pas fixer `cancellation_details.reason` : sans ce marqueur, la
 * résiliation se lirait comme une demande du client et lui serait confirmée à tort.
 *
 * Le SDK présente ce champ comme le commentaire du client qui résilie : un client pourrait y écrire
 * le marqueur. C'est sans effet tant que le portail résilie en fin de période : la confirmation part
 * à la programmation (`customer.subscription.updated`, qui ne lit pas le marqueur), et le
 * `customer.subscription.deleted` de l'échéance sort par `cancel_at_period_end` avant de le lire.
 * Cela cesserait d'être vrai si le portail passait en résiliation immédiate : le client qui écrirait
 * le marqueur ne recevrait pas sa confirmation.
 */
export const REVOCATION_CANCELLATION_COMMENTS = {
  refund: "immojudis:revocation:refund",
  disputeLost: "immojudis:revocation:dispute_lost",
} as const;

type RevocationReason = keyof typeof REVOCATION_CANCELLATION_COMMENTS;

export function isRevocationCancellation(comment: string | null | undefined): boolean {
  return Object.values(REVOCATION_CANCELLATION_COMMENTS).some((marker) => marker === comment);
}

/**
 * Résilie tout de suite l'abonnement Stripe, avec le motif de la coupure : le client n'est plus
 * prélevé, et les événements d'abonnement qui suivent rapportent un état résilié. Un abonnement
 * introuvable ou déjà terminé n'a plus rien à résilier. Le SDK ne donne aucun code d'erreur pour
 * « déjà résilié » : après tout refus autre que « introuvable », l'abonnement est relu, et seul un
 * abonnement terminé ou introuvable vaut résiliation acquise. Sinon le refus remonte et l'événement
 * est rejoué : l'accès ne doit pas être coupé en base d'un abonnement encore prélevé. Si la relecture
 * échoue aussi, l'erreur levée porte les deux messages, et l'échec de la relecture en `cause`.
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
    if (isStripeResourceMissing(cancelError)) return;
    let ended: boolean;
    try {
      ended = await stripeSubscriptionEnded(subscriptionId);
    } catch (retrieveError) {
      throw new Error(
        `Stripe subscription ${subscriptionId}: cancellation refused (${messageOf(cancelError)}), ` +
          `then reading it back failed (${messageOf(retrieveError)}).`,
        { cause: retrieveError },
      );
    }
    if (!ended) throw cancelError;
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** L'abonnement relu chez Stripe est-il terminé, ou introuvable ? */
async function stripeSubscriptionEnded(subscriptionId: string): Promise<boolean> {
  try {
    const subscription = await getStripe().subscriptions.retrieve(subscriptionId);
    return stripeSubscriptionTerminated(subscription.status);
  } catch (error) {
    if (isStripeResourceMissing(error)) return true;
    throw error;
  }
}

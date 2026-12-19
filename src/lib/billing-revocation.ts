import "server-only";
import type Stripe from "stripe";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import {
  getStripe,
  isStripeResourceMissing,
  stripeChargeFullyRefunded,
  stripeObjectId,
} from "@/lib/billing-stripe";
import {
  cancelSubscriptionForRevocation,
  refundRevokesSubscription,
} from "@/lib/billing-refund-scope";
import { isSaleUnlockCharge, recordSaleUnlockChargeState } from "@/lib/billing-sale-unlock";

/**
 * Événements Stripe qui retirent (ou rendent) l'accès payé par une charge : remboursement intégral
 * (`charge.refunded`) et litige (`charge.dispute.*`). Aiguillés par le webhook de `billing.ts`.
 */

type StripePaymentLifecycleState = "disputed" | "dispute_lost" | "cleared" | "refunded";
type StripeReconciledPlanStatus = "active" | "paused" | "cancelled" | "expired";

/**
 * Synchronisation d'un abonnement relu chez Stripe (`syncStripeSubscription` de `billing.ts`), passée
 * par le webhook : ce module n'importe pas `billing.ts`, qui l'importe.
 */
export type SyncStripeSubscription = (
  subscription: Stripe.Subscription,
  userId: string,
  eventCreated: number,
) => Promise<boolean>;

/**
 * Un litige clos en faveur du commerçant, ou qui n'a jamais abouti : `won`, mais aussi
 * `warning_closed` (demande d'information close sans contestation) et `prevented` (litige évité).
 * L'accès est rendu ; `lost` l'enlève, tout autre statut (ouvert, en examen) le suspend.
 */
export function stripeDisputeIsCleared(status: Stripe.Dispute.Status | string): boolean {
  return status === "won" || status === "warning_closed" || status === "prevented";
}

/**
 * Statut d'accès d'une ligne SANS abonnement Stripe (ancien paiement unique) : seule la date de fin
 * en base peut dire si l'accès rendu court encore. Une ligne qui porte un abonnement Stripe ne passe
 * pas par ici : à la clôture du litige, l'abonnement est relu chez Stripe et synchronisé
 * (`syncStripeSubscription`), au lieu de déduire « active » d'une date.
 */
export function stripeDisputeStatusToPlanStatus(
  status: Stripe.Dispute.Status | string,
  currentPeriodEnd: string | null,
  now = new Date(),
): StripeReconciledPlanStatus {
  if (stripeDisputeIsCleared(status)) {
    return currentPeriodEnd && Date.parse(currentPeriodEnd) > now.getTime() ? "active" : "expired";
  }
  if (status === "lost") return "cancelled";
  return "paused";
}

export function stripeDisputeStatusToPaymentState(
  status: Stripe.Dispute.Status | string,
): Exclude<StripePaymentLifecycleState, "refunded"> {
  if (stripeDisputeIsCleared(status)) return "cleared";
  if (status === "lost") return "dispute_lost";
  return "disputed";
}

export async function handleChargeRefunded(
  charge: Stripe.Charge,
  event: Stripe.Event,
): Promise<boolean> {
  if (!stripeChargeFullyRefunded(charge.amount, charge.amount_refunded)) return false;
  // Aiguillage d'abord : un paiement unitaire ne touche jamais l'abonnement, et inversement.
  if (await isSaleUnlockCharge(charge)) {
    return recordSaleUnlockChargeState(charge, "refunded", event);
  }
  const userId = await stripeUserIdFromPaymentObject(charge);
  const paymentIntentId = stripeObjectId(charge.payment_intent);
  if (!userId || !paymentIntentId) return false;
  // Hors de la dernière facture de l'abonnement en cours, rien n'est enregistré : l'état `refunded`
  // ferait refuser à la base les renouvellements suivants du même compte (`payment_reversed`).
  const subscriptionId = await stripeSubscriptionIdOfUser(userId);
  const scope = await refundRevokesSubscription(subscriptionId, charge);
  if (!scope.revokes) return false;
  // Stripe d'abord : si la base échoue ensuite, l'abonnement résilié garde sa dernière facture et
  // l'événement rejoué coupe encore l'accès ; l'ordre inverse pouvait laisser coupé et prélevé.
  // Le litige perdu (`handleChargeDispute`) coupe en base d'abord : sa coupure ne dépend pas de la
  // dernière facture, qu'un renouvellement peut changer avant que l'événement soit rejoué.
  if (!scope.alreadyCancelled) await cancelSubscriptionForRevocation(subscriptionId, "refund");
  return recordStripePaymentState({
    userId,
    paymentIntentId,
    state: "refunded",
    status: "cancelled",
    event,
    revokeImmediately: true,
  });
}

export async function handleChargeDispute(
  dispute: Stripe.Dispute,
  event: Stripe.Event,
  syncStripeSubscription: SyncStripeSubscription,
): Promise<boolean> {
  const charge =
    typeof dispute.charge === "string"
      ? await getStripe().charges.retrieve(dispute.charge)
      : dispute.charge;
  if (await isSaleUnlockCharge(charge)) {
    const state = stripeDisputeStatusToPaymentState(dispute.status);
    return recordSaleUnlockChargeState(charge, state === "cleared" ? "paid" : state, event);
  }
  const userId = await stripeUserIdFromPaymentObject(charge);
  const paymentIntentId = stripeObjectId(charge.payment_intent);
  if (!userId || !paymentIntentId) return false;

  const { data, error } = await supabaseAdmin
    .from("user_subscriptions")
    .select("current_period_end,stripe_subscription_id,stripe_event_created")
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw error;
  // Litige clos en faveur du compte (n° 46) et abonnement Stripe connu : l'état d'accès vient de
  // l'abonnement relu chez Stripe, pas d'une date en base. Entre l'enregistrement du litige et la
  // relecture, l'accès reste suspendu (échec fermé : si Stripe ne répond pas, le webhook est rejoué).
  const subscriptionId = stripeDisputeIsCleared(dispute.status)
    ? (data?.stripe_subscription_id ?? null)
    : null;
  const status: StripeReconciledPlanStatus = subscriptionId
    ? "paused"
    : stripeDisputeStatusToPlanStatus(dispute.status, data?.current_period_end ?? null);
  const recorded = await recordStripePaymentState({
    userId,
    paymentIntentId,
    state: stripeDisputeStatusToPaymentState(dispute.status),
    status,
    event,
    revokeImmediately: status === "cancelled",
  });
  // Litige perdu : la base d'abord, puis Stripe, à l'inverse du remboursement (`handleChargeRefunded`).
  // La coupure ne dépend ici que du statut porté par l'événement : rejoué après un échec de la
  // résiliation, il réécrit le même état et retente la résiliation.
  if (recorded && status === "cancelled") {
    await cancelSubscriptionForRevocation(data?.stripe_subscription_id, "disputeLost");
  }
  if (recorded && subscriptionId) {
    let current: Stripe.Subscription | null = null;
    try {
      current = await getStripe().subscriptions.retrieve(subscriptionId);
    } catch (retrieveError) {
      if (!isStripeResourceMissing(retrieveError)) throw retrieveError;
    }
    if (!current) {
      // Abonnement introuvable chez Stripe (404) : rien à relire. On ne laisse pas « paused » à vie ;
      // on applique la règle des lignes sans abonnement (date de fin en base). Même événement, donc
      // l'enregistrement est rejoué sans effet de bord sur l'état du paiement.
      await recordStripePaymentState({
        userId,
        paymentIntentId,
        state: stripeDisputeStatusToPaymentState(dispute.status),
        status: stripeDisputeStatusToPlanStatus(dispute.status, data?.current_period_end ?? null),
        event,
        revokeImmediately: false,
      });
    }
    if (current) {
      // Le litige n'est plus « ouvert » (état « cleared » enregistré ci-dessus). La relecture vient
      // d'être faite : on la date du plus récent de l'événement et du dernier état appliqué, pour
      // qu'un événement d'abonnement livré dans le désordre ne la fasse pas écarter comme périmée.
      await syncStripeSubscription(
        current,
        userId,
        Math.max(event.created, data?.stripe_event_created ?? 0),
      );
    }
  }
  return recorded;
}

async function stripeSubscriptionIdOfUser(userId: string): Promise<string | null> {
  const { data, error } = await supabaseAdmin
    .from("user_subscriptions")
    .select("stripe_subscription_id")
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw error;
  return data?.stripe_subscription_id ?? null;
}

async function stripeUserIdFromPaymentObject(charge: Stripe.Charge): Promise<string | null> {
  if (charge.metadata?.user_id) return charge.metadata.user_id;
  const paymentIntentValue = charge.payment_intent;
  if (paymentIntentValue) {
    const paymentIntent =
      typeof paymentIntentValue === "string"
        ? await getStripe().paymentIntents.retrieve(paymentIntentValue)
        : paymentIntentValue;
    if (paymentIntent.metadata?.user_id) return paymentIntent.metadata.user_id;
  }
  // Subscription invoices carry no ImmoJudis metadata: the Stripe customer is
  // the reliable link to the account.
  const customerId = stripeObjectId(charge.customer);
  if (!customerId) return null;
  const { data, error } = await supabaseAdmin
    .from("user_subscriptions")
    .select("user_id")
    .eq("stripe_customer_id", customerId)
    .maybeSingle();
  if (error) throw error;
  return data?.user_id ?? null;
}

async function recordStripePaymentState({
  userId,
  paymentIntentId,
  state,
  status,
  event,
  revokeImmediately,
}: {
  userId: string;
  paymentIntentId: string;
  state: StripePaymentLifecycleState;
  status: StripeReconciledPlanStatus;
  event: Stripe.Event;
  revokeImmediately: boolean;
}): Promise<boolean> {
  const { data, error } = await supabaseAdmin.rpc("record_stripe_payment_state", {
    p_entitlement_status: status,
    p_event_created: event.created,
    p_event_id: event.id,
    p_event_type: event.type,
    p_payment_intent_id: paymentIntentId,
    p_revoke_immediately: revokeImmediately,
    p_state: state,
    p_user_id: userId,
  });
  if (error) throw new Error(error.message || "Stripe payment reconciliation failed.");
  return data?.[0]?.recorded === true;
}

import "server-only";
import type Stripe from "stripe";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import {
  getStripe,
  invoicePaymentDesignatesCharge,
  invoicePaymentSettled,
  isStripeResourceMissing,
  listCustomerSubscriptions,
  retrieveStripeSubscriptionIfExists,
  stripeChargeFullyRefunded,
  type StripeDisputePaymentState,
  stripeDisputeIsCleared,
  stripeDisputeStatusToPaymentState,
  stripeObjectId,
  stripeSubscriptionTerminated,
  userIdOfStripeCustomer,
} from "@/lib/billing-stripe";
import {
  resumeCollectionAfterDispute,
  suspendCollectionForDispute,
} from "@/lib/billing-dispute-collection";
import {
  isSaleUnlockCharge,
  recordSaleUnlockChargeState,
  recordSaleUnlockDispute,
} from "@/lib/billing-sale-unlock";
import { MANUAL_GRANT_COLUMNS, manualGrantInEffectSince } from "@/lib/manual-grant";

/**
 * Événements Stripe qui retirent (ou rendent) l'accès payé par une charge : remboursement intégral
 * (`charge.refunded`) et litige (`charge.dispute.*`). Pour un paiement d'abonnement : quand l'accès
 * Analyse est coupé, et comment la résiliation qui suit est marquée chez Stripe pour ne pas être
 * confirmée au client comme une résiliation qu'il aurait demandée. Pendant un litige, les
 * prélèvements sont aussi suspendus chez Stripe, puis repris à sa clôture en faveur du compte
 * (`billing-dispute-collection.ts`).
 */

type StripePaymentLifecycleState = StripeDisputePaymentState | "refunded";
type StripeReconciledPlanStatus = "active" | "paused" | "cancelled" | "expired";

/**
 * Synchronisation d'un abonnement relu chez Stripe (`syncStripeSubscription` de `billing.ts`), passée
 * par le webhook : ce module n'importe pas `billing.ts`, qui l'importe.
 */
type SyncStripeSubscription = (
  subscription: Stripe.Subscription,
  userId: string,
  eventCreated: number,
) => Promise<unknown>;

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
  if (typeof invoice === "string") {
    throw new Error(
      `Stripe subscription ${subscription.id}: latest invoice payments not expanded.`,
    );
  }
  return chargePaysInvoice(invoice, charge);
}

/** La charge a-t-elle réglé cette facture ? Lue sans ses paiements, ou tronquée sans la charge : erreur. */
function chargePaysInvoice(
  invoice: Stripe.Invoice,
  charge: Pick<Stripe.Charge, "id" | "payment_intent">,
): boolean {
  if (!invoice.payments) {
    throw new Error(`Stripe invoice ${invoice.id}: payments not expanded.`);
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

/**
 * L'abonnement Stripe que le remboursement intégral de `charge` coupe : celui dont elle a réglé la
 * dernière facture, relue chez Stripe (pas dans l'événement, qui peut arriver après le
 * renouvellement). D'abord `storedId`, l'abonnement de la ligne du compte ; sinon un autre abonnement
 * du même client Stripe, que la ligne ne porte pas encore (webhooks du checkout à venir) et qui n'est
 * pas terminé. Sinon (mois antérieur, ancien abonnement, aucun abonnement), `null` et rien n'est
 * écrit : la trace est ce journal, sans donnée personnelle. Une erreur de Stripe remonte et fait
 * rejouer l'événement.
 */
async function subscriptionRevokedByRefund(
  storedId: string | null,
  charge: Pick<Stripe.Charge, "id" | "payment_intent" | "customer">,
): Promise<Stripe.Subscription | null> {
  const stored = storedId
    ? await retrieveStripeSubscriptionIfExists(storedId, { expand: ["latest_invoice.payments"] })
    : null;
  if (stored && chargePaysLatestInvoice(stored, charge)) return stored;

  const customerId = stripeObjectId(charge.customer);
  const others = customerId
    ? (
        await listCustomerSubscriptions(getStripe(), customerId, ["data.latest_invoice.payments"])
      ).filter((subscription) => subscription.id !== storedId)
    : [];
  const paid = others.find((subscription) => chargePaysLatestInvoice(subscription, charge));
  // Terminé alors que la ligne porte un autre abonnement : plus rien à résilier ni à fermer.
  if (paid && !(storedId && stripeSubscriptionTerminated(paid.status))) return paid;

  const reason: KeptReason =
    storedId && !stored
      ? "stripe_subscription_missing"
      : stored || others.length > 0
        ? "not_latest_invoice_payment"
        : "no_stripe_subscription";
  console[KEPT_REASON_LOG_LEVEL[reason]](
    "[billing] full refund outside the current subscription invoice: access kept",
    { charge: charge.id, subscription: storedId, reason },
  );
  return null;
}

/** Pages de factures lues au plus par abonnement (100 factures par page). */
const MAX_INVOICE_PAGES = 10;

/**
 * La charge a-t-elle réglé une facture de l'abonnement ? Un litige s'ouvre et se perd des semaines après
 * le paiement : toutes les factures comptent, pas la dernière seulement. Au-delà de `MAX_INVOICE_PAGES`
 * pages sans la charge, la réponse est inconnue : l'erreur fait rejouer l'événement.
 */
async function subscriptionPaidByCharge(
  subscriptionId: string,
  charge: Pick<Stripe.Charge, "id" | "payment_intent">,
): Promise<boolean> {
  let startingAfter: string | undefined;
  for (let page = 0; page < MAX_INVOICE_PAGES; page += 1) {
    const invoices = await getStripe().invoices.list({
      subscription: subscriptionId,
      limit: 100,
      expand: ["data.payments"],
      ...(startingAfter ? { starting_after: startingAfter } : {}),
    });
    if (invoices.data.some((invoice) => chargePaysInvoice(invoice, charge))) return true;
    if (!invoices.has_more) return false;
    startingAfter = invoices.data.at(-1)?.id;
    if (!startingAfter) break;
  }
  throw new Error(`Stripe subscription ${subscriptionId}: invoices list truncated.`);
}

/**
 * L'abonnement du client Stripe que la charge contestée a payé, terminé compris ; `null` s'il n'est pas
 * trouvé. Rien trouvé : la trace est le journal, sans donnée personnelle.
 */
async function subscriptionPaidBy(
  charge: Pick<Stripe.Charge, "id" | "payment_intent" | "customer">,
): Promise<Stripe.Subscription | null> {
  const customerId = stripeObjectId(charge.customer);
  const subscriptions = customerId ? await listCustomerSubscriptions(getStripe(), customerId) : [];
  for (const subscription of subscriptions) {
    if (await subscriptionPaidByCharge(subscription.id, charge)) return subscription;
  }
  console.info("[billing] payment dispute: no subscription paid by the charge", {
    charge: charge.id,
    reason: customerId ? "charge_not_matched" : "no_stripe_customer",
  });
  return null;
}

/**
 * Applique à la ligne du compte l'état d'un abonnement résilié pour un remboursement ou un litige perdu,
 * sans attendre `customer.subscription.deleted`. Rien si la ligne porte un autre abonnement ou aucun, ni si
 * son accès vient d'une attribution manuelle en vigueur. À appeler après la résiliation : la ligne est
 * relue, un événement de l'abonnement a pu l'écrire entre-temps. `subscription` a pu être lu avant la
 * résiliation : si Stripe ne le connaît plus, c'est l'état résilié qui s'applique.
 */
async function closeAccessOfRevokedSubscription(
  subscription: Stripe.Subscription,
  userId: string,
  eventCreated: number,
  syncStripeSubscription: SyncStripeSubscription,
): Promise<void> {
  const row = await subscriptionRowOfUser(userId);
  if (row?.stripe_subscription_id !== subscription.id) return;
  if (manualGrantInEffectSince(row) !== null) return;
  await syncStripeSubscription(
    { ...subscription, status: "canceled" },
    userId,
    Math.max(eventCreated, row.stripe_event_created ?? 0),
  );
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
    let current: Stripe.Subscription | null;
    try {
      current = await retrieveStripeSubscriptionIfExists(subscriptionId);
    } catch (retrieveError) {
      throw new Error(
        `Stripe subscription ${subscriptionId}: cancellation refused (${messageOf(cancelError)}), ` +
          `then reading it back failed (${messageOf(retrieveError)}).`,
        { cause: retrieveError },
      );
    }
    if (current && !stripeSubscriptionTerminated(current.status)) throw cancelError;
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export async function handleChargeRefunded(
  charge: Stripe.Charge,
  event: Stripe.Event,
  syncStripeSubscription: SyncStripeSubscription,
): Promise<boolean> {
  if (!stripeChargeFullyRefunded(charge.amount, charge.amount_refunded)) return false;
  // Aiguillage d'abord : un paiement unitaire ne touche jamais l'abonnement, et inversement.
  if (await isSaleUnlockCharge(charge)) {
    return recordSaleUnlockChargeState(charge, "refunded", event);
  }
  const userId = await stripeUserIdFromPaymentObject(charge);
  const paymentIntentId = stripeObjectId(charge.payment_intent);
  if (!paymentIntentId) return false;
  if (!userId) return recordDetachedPaymentState(paymentIntentId, "refunded", event);
  // Hors de la dernière facture de l'abonnement en cours, rien n'est enregistré : l'état `refunded`
  // ferait refuser à la base les renouvellements suivants du même compte (`payment_reversed`).
  const storedId = (await subscriptionRowOfUser(userId))?.stripe_subscription_id ?? null;
  const revoked = await subscriptionRevokedByRefund(storedId, charge);
  if (!revoked) return false;
  // Stripe d'abord, puis la base. Si la base échoue ensuite, l'abonnement résilié garde sa dernière
  // facture et l'événement rejoué enregistre le remboursement et ferme l'accès ; l'ordre inverse
  // pourrait laisser coupé et prélevé.
  // Le litige perdu (`handleChargeDispute`) coupe en base d'abord : sa coupure ne dépend pas de la
  // dernière facture, qu'un renouvellement peut changer avant que l'événement soit rejoué.
  // La résiliation vaut aussi pour les événements d'abonnement qui arrivent ensuite : chacun relit
  // l'abonnement chez Stripe (`syncStripeSubscription`), et un abonnement résilié n'ouvre pas l'accès.
  if (!stripeSubscriptionTerminated(revoked.status)) {
    await cancelSubscriptionForRevocation(revoked.id, "refund");
  }
  // La ligne porte un autre abonnement : ses renouvellements ne dépendent pas de ce paiement, qui n'est
  // pas enregistré.
  if (storedId && revoked.id !== storedId) {
    await closeAccessOfRevokedSubscription(revoked, userId, event.created, syncStripeSubscription);
    return true;
  }
  const { recorded } = await recordStripePaymentState({
    userId,
    paymentIntentId,
    state: "refunded",
    status: "cancelled",
    // La base refuse les états plus anciens que le remboursement (`payment_reversed`), et ceux d'un
    // abonnement souscrit ensuite n'en dépendent pas : daté au plus tard de la fin de l'abonnement
    // remboursé, ou de sa création quand la ligne n'en porte aucun (un autre peut déjà courir).
    event: {
      ...event,
      created: Math.min(
        event.created,
        (storedId ? revoked.ended_at : revoked.created) ?? event.created,
      ),
    },
    revokeImmediately: true,
  });
  await closeAccessOfRevokedSubscription(revoked, userId, event.created, syncStripeSubscription);
  return recorded;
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
  const state = stripeDisputeStatusToPaymentState(dispute.status);
  if (await isSaleUnlockCharge(charge)) {
    return recordSaleUnlockDispute(charge, dispute, event);
  }
  const userId = await stripeUserIdFromPaymentObject(charge);
  const paymentIntentId = stripeObjectId(charge.payment_intent);
  if (!paymentIntentId) return false;
  if (!userId) return recordDetachedPaymentState(paymentIntentId, state, event);

  const row = await subscriptionRowOfUser(userId);
  const storedId = row?.stripe_subscription_id ?? null;
  // Un litige ne touche que l'abonnement payé par la charge : la ligne du compte peut en porter un autre,
  // dont ni l'accès ni les prélèvements ne changent. Introuvable chez Stripe : celui que la base rattache
  // déjà à ce paiement ; inconnu d'elle aussi : celui de la ligne.
  // Cherché avant toute écriture et toute résiliation : une lecture en échec ne laisse rien à moitié fait.
  const paid = await subscriptionPaidBy(charge);
  const paidId = paid?.id ?? (await recordedSubscriptionOf(paymentIntentId));
  const subscriptionId = paidId ?? storedId;
  const carriedByRow = subscriptionId === storedId;
  // Datée du plus récent de l'événement et du dernier état appliqué, pour qu'un événement
  // d'abonnement livré dans le désordre ne fasse pas écarter la relecture comme périmée.
  const syncRow = async (subscription: Stripe.Subscription) => {
    if (!carriedByRow) return;
    await syncStripeSubscription(
      subscription,
      userId,
      Math.max(event.created, row?.stripe_event_created ?? 0),
    );
  };
  // Litige clos en faveur du compte et abonnement Stripe connu : l'état d'accès vient de
  // l'abonnement relu chez Stripe, pas d'une date en base. Entre l'enregistrement du litige et la
  // relecture, l'accès reste suspendu (échec fermé : si Stripe ne répond pas, le webhook est rejoué).
  const clearedId = stripeDisputeIsCleared(dispute.status) ? subscriptionId : null;
  const status: StripeReconciledPlanStatus = clearedId
    ? "paused"
    : stripeDisputeStatusToPlanStatus(dispute.status, row?.current_period_end ?? null);
  // La base n'écrit la ligne du compte que si elle porte l'abonnement payé, ou s'il n'est pas connu.
  const { recorded, effectiveState } = await recordStripePaymentState({
    userId,
    paymentIntentId,
    subscriptionId: paidId ?? undefined,
    state,
    status,
    event,
    revokeImmediately: status === "cancelled",
  });
  // La base d'abord, puis Stripe, à l'inverse du remboursement (`handleChargeRefunded`). Litige
  // perdu : la coupure ne dépend que du statut porté par l'événement ; rejoué après un échec de la
  // résiliation, il réécrit le même état et la retente. La résiliation ne touche ni la suspension
  // ni les factures retenues : après elle, plus rien n'est prélevé. Litige ouvert : l'accès est
  // coupé en base avant que l'encaissement soit suspendu chez Stripe, ce qui laisse le recontrôle
  // de la reprise (`resumeCollectionAfterDispute`) voir un litige qui s'ouvre pendant elle. La
  // résiliation, la suspension et la relecture du litige clos suivent l'enregistrement quel que soit
  // son retour.
  if (status === "cancelled") {
    if (!paid || !stripeSubscriptionTerminated(paid.status)) {
      await cancelSubscriptionForRevocation(subscriptionId, "disputeLost");
    }
    if (paid && !carriedByRow) {
      await closeAccessOfRevokedSubscription(paid, userId, event.created, syncStripeSubscription);
    }
  }
  // Litige ouvert, tel que la base le retient : un `charge.dispute.created` relivré après la
  // clôture du même paiement n'est pas appliqué (`effectiveState` reste `cleared`) et ne suspend rien.
  if (state === "disputed" && effectiveState === "disputed" && subscriptionId) {
    const { outcome, subscription } = await suspendCollectionForDispute(subscriptionId, dispute.id);
    if (subscription) await syncRow(subscription);
    console.info("[billing] payment dispute opened: collection", {
      subscription: subscriptionId,
      dispute: dispute.id,
      outcome,
    });
  }
  if (clearedId) {
    const current = await retrieveStripeSubscriptionIfExists(clearedId);
    if (!current) {
      // Abonnement introuvable chez Stripe (404) : rien à relire. On ne laisse pas « paused » à vie ;
      // on applique la règle des lignes sans abonnement (date de fin en base). Même événement, donc
      // l'enregistrement est rejoué sans effet de bord sur l'état du paiement.
      await recordStripePaymentState({
        userId,
        paymentIntentId,
        subscriptionId: paidId ?? undefined,
        state,
        status: stripeDisputeStatusToPlanStatus(dispute.status, row?.current_period_end ?? null),
        event,
        revokeImmediately: false,
      });
    } else {
      // Le litige n'est plus « ouvert » (état « cleared » enregistré ci-dessus). L'encaissement
      // reprend d'abord chez Stripe ; la synchronisation, qui rouvre l'accès, vient en dernier et
      // n'a pas lieu si un appel à Stripe échoue.
      const { outcome, subscription } = await resumeCollectionAfterDispute(
        current,
        userId,
        dispute.id,
      );
      await syncRow(subscription);
      console.info("[billing] payment dispute cleared: collection", {
        subscription: subscription.id,
        dispute: dispute.id,
        outcome,
      });
    }
  }
  return recorded;
}

/** La ligne d'abonnement du compte, seule lecture qu'en font le remboursement et le litige. */
async function subscriptionRowOfUser(userId: string) {
  const { data, error } = await supabaseAdmin
    .from("user_subscriptions")
    .select(`stripe_subscription_id,stripe_event_created,${MANUAL_GRANT_COLUMNS}`)
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw error;
  return data;
}

/** L'abonnement que la base rattache à ce paiement ; `null` si elle ne connaît pas l'un ou l'autre. */
async function recordedSubscriptionOf(paymentIntentId: string): Promise<string | null> {
  const { data, error } = await supabaseAdmin
    .from("stripe_payment_lifecycle")
    .select("stripe_subscription_id")
    .eq("payment_intent_id", paymentIntentId)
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
  return userIdOfStripeCustomer(charge.customer);
}

async function recordStripePaymentState({
  userId,
  paymentIntentId,
  subscriptionId,
  state,
  status,
  event,
  revokeImmediately,
}: {
  userId: string;
  paymentIntentId: string;
  /** Abonnement payé, quand il est connu ; sinon l'état vaut pour tout le compte. */
  subscriptionId?: string;
  state: StripePaymentLifecycleState;
  status: StripeReconciledPlanStatus;
  event: Stripe.Event;
  revokeImmediately: boolean;
}): Promise<{ recorded: boolean; effectiveState: string | null }> {
  const { data, error } = await supabaseAdmin.rpc("record_stripe_payment_state", {
    p_entitlement_status: status,
    p_event_created: event.created,
    p_event_id: event.id,
    p_event_type: event.type,
    p_payment_intent_id: paymentIntentId,
    p_revoke_immediately: revokeImmediately,
    p_state: state,
    p_stripe_subscription_id: subscriptionId,
    p_user_id: userId,
  });
  if (error) throw new Error(error.message || "Stripe payment reconciliation failed.");
  // `effective_state` : l'état du paiement que la base retient après l'appel, celui de l'événement
  // ou celui d'un événement plus récent déjà appliqué.
  return {
    recorded: data?.[0]?.recorded === true,
    effectiveState: data?.[0]?.effective_state ?? null,
  };
}

/**
 * Aucun compte pour ce paiement : si sa ligne est une preuve détachée (compte supprimé), son état suit
 * l'événement, et rien d'autre ne change. Même ordre que `record_stripe_payment_state` : un paiement
 * remboursé le reste, un événement plus ancien que le dernier appliqué est ignoré, un remboursement
 * s'applique toujours. Faux quand aucune ligne n'est mise à jour.
 */
async function recordDetachedPaymentState(
  paymentIntentId: string,
  state: StripePaymentLifecycleState,
  event: Stripe.Event,
): Promise<boolean> {
  const update = supabaseAdmin
    .from("stripe_payment_lifecycle")
    .update({
      state,
      last_event_id: event.id,
      last_event_type: event.type,
      last_event_created: event.created,
    })
    .eq("payment_intent_id", paymentIntentId)
    .is("user_id", null)
    .neq("state", "refunded");
  const { data, error } = await (
    state === "refunded" ? update : update.lt("last_event_created", event.created)
  ).select("payment_intent_id");
  if (error) throw new Error(error.message || "Detached Stripe payment update failed.");
  return data.length > 0;
}

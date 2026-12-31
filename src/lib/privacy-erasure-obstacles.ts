import "server-only";
import type Stripe from "stripe";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import type { Database } from "@/integrations/supabase/types";
import { userHasOpenPaymentDispute } from "@/lib/billing-dispute-collection";
import {
  findStripeCustomersOfAccount,
  getStripe,
  isStripeResourceMissing,
  listCustomerSubscriptions,
  stripeChargeFullyRefunded,
  stripeDisputeStatusToPaymentState,
  stripeObjectId,
  stripeSubscriptionTerminated,
  type StripeDisputePaymentState,
} from "@/lib/billing-stripe";
import { formatDate } from "@/lib/format/dates";
import { asRecord, stringValue } from "@/lib/guards";
import { isPlanPeriodActive } from "@/lib/plans";
import {
  OPEN_PRIVACY_REQUEST_STATUSES,
  privacyRequestTypeLabel,
} from "@/lib/privacy-request-types";
import { formatEuroCents } from "@/lib/sale-unlock-offer-texts";
import { withdrawalLastDay, withinWithdrawalDisplay } from "@/lib/withdrawal-period";
import {
  hasLiveDeductionReservation,
  isCheckoutReservationLive,
  isDeductedPurchase,
  listRecentPaidPurchases,
  readAnalysisSubscriptionContract,
} from "@/lib/withdrawable-contracts";

/** États d'un achat à l'unité où plus aucun paiement n'est en jeu (`expired` : jamais payé). */
const SETTLED_PURCHASE_STATES = ["paid", "refunded", "expired"];
/** Une page de paiement Stripe expire en 24 heures au plus : au-delà, l'achat ne sera plus payé. */
const PAYMENT_PAGE_LIFETIME_MS = 48 * 3_600_000;
const OPEN_DISPUTE = "Un paiement est contesté auprès de la banque.";
const ENDED_SUBSCRIPTION_STATUSES = ["cancelled", "expired"];

export type ErasureObstacles = {
  /** Se règle ou se termine : l'effacement attend. */
  refusals: string[];
  /** N'évoluera plus : un administrateur peut confirmer chaque motif ; sans lui, c'est un refus. */
  confirmations: string[];
};

function merged(parts: ErasureObstacles[]): ErasureObstacles {
  return {
    refusals: [...new Set(parts.flatMap(({ refusals }) => refusals))],
    confirmations: [...new Set(parts.flatMap(({ confirmations }) => confirmations))],
  };
}

/**
 * Clients Stripe du compte, par identifiant : ceux que la recherche par métadonnée `user_id` retrouve (achats à
 * l'unité : la base n'en garde pas l'identifiant) et celui de l'abonnement (`user_subscriptions`), `null` si la
 * recherche ne l'a pas rendu.
 */
export async function stripeCustomersOfAccount(
  stripe: Stripe,
  userId: string,
): Promise<Map<string, Stripe.Customer | null>> {
  const [{ data, error }, found] = await Promise.all([
    supabaseAdmin
      .from("user_subscriptions")
      .select("stripe_customer_id")
      .eq("user_id", userId)
      .maybeSingle(),
    findStripeCustomersOfAccount(stripe, userId),
  ]);
  if (error) throw error;
  const customers = new Map<string, Stripe.Customer | null>(
    found.map((customer) => [customer.id, customer]),
  );
  const subscribed = data?.stripe_customer_id;
  if (subscribed && !customers.has(subscribed)) customers.set(subscribed, null);
  return customers;
}

/**
 * Au plus ce que le titulaire n'a pas reçu, en centimes : les remboursements échoués, dans la limite de ce qui
 * n'est pas rendu. Un remboursement partiel échoué puis refait compte encore : Stripe ne relie pas les deux.
 */
function unreceivedRefundCents(charge: Stripe.Charge): number {
  const total = (status: string) =>
    (charge.refunds?.data ?? [])
      .filter((refund) => refund.status === status)
      .reduce((sum, { amount }) => sum + amount, 0);
  return Math.min(total("failed"), charge.amount - total("succeeded"));
}

/** Paiement d'un achat à l'unité (`purchase_id`, posé par sa session) encaissé sans que la base l'ait enregistré. */
function isUnrecordedPurchasePayment(
  charge: Stripe.Charge,
  purchases: readonly PurchaseRow[],
): boolean {
  const intent = charge.payment_intent;
  const metadata = {
    ...charge.metadata,
    ...(intent && typeof intent === "object" ? intent.metadata : {}),
  };
  return (
    charge.status === "succeeded" &&
    Boolean(metadata.purchase_id) &&
    !stripeChargeFullyRefunded(charge.amount, charge.amount_refunded) &&
    // La base n'écrit le PaymentIntent qu'à l'enregistrement du paiement.
    !purchases.some(
      (row) => row.payment_intent_id && row.payment_intent_id === stripeObjectId(intent),
    )
  );
}

/** États des litiges d'un paiement ; aucune lecture s'il n'a jamais été contesté. */
async function disputeStatesOf(
  stripe: Stripe,
  charge: Stripe.Charge,
): Promise<StripeDisputePaymentState[]> {
  if (!charge.disputed) return [];
  const { data } = await stripe.disputes.list({ charge: charge.id, limit: 100 });
  return data.map(({ status }) => stripeDisputeStatusToPaymentState(status));
}

/** La base connaît-elle le litige ouvert de ce paiement ? Il relève alors de `creditAndDisputeObstacles`. */
async function isDisputeRecorded(
  charge: Stripe.Charge,
  purchases: readonly PurchaseRow[],
): Promise<boolean> {
  const paymentIntentId = stripeObjectId(charge.payment_intent);
  if (!paymentIntentId) return false;
  if (
    purchases.some((row) => row.payment_intent_id === paymentIntentId && row.state === "disputed")
  ) {
    return true;
  }
  const { data, error } = await supabaseAdmin
    .from("stripe_payment_lifecycle")
    .select("state")
    .eq("payment_intent_id", paymentIntentId)
    .maybeSingle();
  if (error) throw error;
  return data?.state === "disputed";
}

async function stripeCustomerObstacles(
  stripe: Stripe,
  customerId: string,
  found: Stripe.Customer | null,
  purchases: readonly PurchaseRow[],
): Promise<ErasureObstacles> {
  const refusals: string[] = [];
  const confirmations: string[] = [];

  async function readBalance() {
    const customer = found ?? (await stripe.customers.retrieve(customerId));
    if (!customer.deleted && customer.balance < 0) {
      refusals.push(
        `Un avoir de ${formatEuroCents(-customer.balance)} reste au solde du client Stripe : le régler d'abord.`,
      );
    }
  }
  async function readSubscriptions() {
    const subscriptions = await listCustomerSubscriptions(stripe, customerId);
    if (subscriptions.some(({ status }) => !stripeSubscriptionTerminated(status))) {
      refusals.push("Un abonnement n'est pas terminé chez Stripe.");
    }
  }
  async function readInvoices() {
    // Une facture abandonnée par l'opérateur (`uncollectible`) n'est plus à régler.
    const open = await stripe.invoices.list({ customer: customerId, status: "open", limit: 1 });
    if (open.data.length) refusals.push("Une facture n'est pas réglée chez Stripe.");
  }
  async function readCharges() {
    for await (const charge of stripe.charges.list({
      customer: customerId,
      limit: 100,
      expand: ["data.refunds", "data.payment_intent"],
    })) {
      const statuses = (charge.refunds?.data ?? []).map(({ status }) => status ?? "");
      if (statuses.some((status) => !["succeeded", "failed", "canceled"].includes(status))) {
        refusals.push("Un remboursement est en cours chez Stripe.");
      }
      const unreceived = unreceivedRefundCents(charge);
      if (unreceived > 0) {
        confirmations.push(
          `Le titulaire peut ne pas avoir reçu jusqu'à ${formatEuroCents(unreceived)} (paiement ${charge.id}). Confirmer seulement s'il a été remboursé autrement.`,
        );
      }
      const disputes = await disputeStatesOf(stripe, charge);
      // Litige perdu : la banque a déjà rendu la somme au titulaire.
      if (!disputes.includes("dispute_lost") && isUnrecordedPurchasePayment(charge, purchases)) {
        refusals.push("Un paiement reçu par Stripe n'est pas enregistré : le régler d'abord.");
      }
      if (disputes.includes("disputed") && !(await isDisputeRecorded(charge, purchases))) {
        refusals.push(OPEN_DISPUTE);
      }
    }
  }

  const reads = await Promise.allSettled([
    readBalance(),
    readSubscriptions(),
    readInvoices(),
    readCharges(),
  ]);
  for (const read of reads) {
    // Client inconnu de Stripe : plus rien à y lire.
    if (read.status === "rejected" && !isStripeResourceMissing(read.reason)) throw read.reason;
  }
  return { refusals, confirmations };
}

/** Ce qui est encore en jeu chez Stripe, que la base peut ignorer. */
async function stripeObstacles(
  userId: string,
  purchases: readonly PurchaseRow[],
): Promise<ErasureObstacles> {
  const stripe = getStripe();
  const customers = await stripeCustomersOfAccount(stripe, userId);
  return merged(
    await Promise.all(
      [...customers].map(([id, found]) => stripeCustomerObstacles(stripe, id, found, purchases)),
    ),
  );
}

type PurchaseRow = Pick<
  Database["public"]["Tables"]["sale_unlock_purchases"]["Row"],
  | "state"
  | "payment_intent_id"
  | "created_at"
  | "updated_at"
  | "paid_at"
  | "deduction_reserved_token"
  | "deduction_reserved_at"
  | "deducted_checkout_session_id"
>;

async function readPurchases(userId: string): Promise<PurchaseRow[]> {
  const { data, error } = await supabaseAdmin
    .from("sale_unlock_purchases")
    .select(
      "state,payment_intent_id,created_at,updated_at,paid_at,deduction_reserved_token,deduction_reserved_at,deducted_checkout_session_id",
    )
    .eq("user_id", userId);
  if (error) throw error;
  return data;
}

/**
 * Paiement encore possible : page ouverte depuis peu, ou déduction d'un abonnement en cours de paiement.
 * `updated_at` : une nouvelle tentative reprend la même ligne en attente et y rattache une nouvelle page.
 */
function isAwaitingPayment(purchase: PurchaseRow, now: Date): boolean {
  if (hasLiveDeductionReservation(purchase, now)) return true;
  return (
    purchase.state === "pending" &&
    now.getTime() - Date.parse(purchase.updated_at) < PAYMENT_PAGE_LIFETIME_MS
  );
}

/** Achat fait depuis `since` : réservé, payé, ou relancé par une nouvelle page de paiement. */
function isMadeSince(purchase: PurchaseRow, since: string): boolean {
  return [
    purchase.created_at,
    purchase.paid_at,
    purchase.state === "pending" ? purchase.updated_at : null,
  ].some((date) => date !== null && Date.parse(date) > Date.parse(since));
}

/** Rôle du compte. Sans profil, rien n'établit qu'il n'est pas administrateur : jamais à confirmer. */
async function roleObstacles(userId: string): Promise<ErasureObstacles> {
  const { data, error } = await supabaseAdmin
    .from("user_profiles")
    .select("user_role")
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw error;
  const refusals: string[] = [];
  if (data?.user_role === "admin")
    refusals.push("Un compte administrateur ne peut pas être effacé.");
  if (!data?.user_role) {
    refusals.push("Le rôle de ce compte est inconnu : son profil est absent, à rétablir d'abord.");
  }
  return { refusals, confirmations: [] };
}

async function otherRequestObstacles(requestId: string, userId: string): Promise<ErasureObstacles> {
  const { data, error } = await supabaseAdmin
    .from("data_subject_requests")
    .select("request_type")
    .eq("user_id", userId)
    .neq("id", requestId)
    .in("status", OPEN_PRIVACY_REQUEST_STATUSES);
  if (error) throw error;
  const types = [...new Set(data.map((row) => privacyRequestTypeLabel(row.request_type)))];
  return {
    refusals: types.length
      ? [
          `Une autre demande de ce compte est ouverte (${types.join(", ")}) : la traiter avant d'effacer.`,
        ]
      : [],
    confirmations: [],
  };
}

/**
 * Abonnement Analyse et accès payé d'avance. Chacun de ces refus vaut aussi à la reprise (`since`) : aucun
 * n'existait au départ, puisqu'il l'aurait arrêté.
 */
async function subscriptionObstacles(
  userId: string,
  now: Date,
  since: string | null,
): Promise<ErasureObstacles> {
  const [subscription, contract, accessGrants] = await Promise.all([
    supabaseAdmin
      .from("user_subscriptions")
      .select("status,current_period_end,stripe_subscription_id,metadata")
      .eq("user_id", userId)
      .maybeSingle(),
    readAnalysisSubscriptionContract(userId),
    supabaseAdmin
      .from("stripe_checkout_access_grants")
      .select("access_end")
      .eq("user_id", userId)
      .gt("access_end", now.toISOString())
      .limit(1),
  ]);
  if (subscription.error) throw subscription.error;
  if (accessGrants.error) throw accessGrants.error;
  const refusals: string[] = [];
  const confirmations: string[] = [];
  const recorded = subscription.data;
  if (recorded && isPlanPeriodActive(recorded.status, recorded.current_period_end, now)) {
    refusals.push(
      `Abonnement Analyse actif (période payée jusqu'au ${formatDate(recorded.current_period_end)}).`,
    );
  }
  const terminated = ENDED_SUBSCRIPTION_STATUSES.includes(recorded?.status ?? "");
  if (recorded?.stripe_subscription_id && !terminated) {
    refusals.push("L'abonnement enregistré n'est pas terminé.");
  }
  const { analyse_checkout_reserved_at: checkoutReservedAt } = asRecord(recorded?.metadata);
  if (isCheckoutReservationLive(stringValue(checkoutReservedAt), now)) {
    refusals.push("Un paiement d'abonnement est ouvert.");
  }
  if (accessGrants.data.length) refusals.push("Un accès payé d'avance est encore ouvert.");
  if (contract && !withdrawalLastDay(contract.subscribedAt)) {
    const reason =
      "Abonnement Analyse à date de souscription inconnue : sa rétractation peut rester possible.";
    if (!terminated) refusals.push(reason);
    else if (!since) confirmations.push(reason);
  } else if (contract && withinWithdrawalDisplay(contract.subscribedAt, now)) {
    refusals.push(
      "Abonnement Analyse souscrit depuis moins de 14 jours (calcul prudent, marge de 24 heures comprise) : attendre la fin du délai de rétractation.",
    );
  }
  return { refusals, confirmations };
}

/** Crédits et contestations. Sans la fonction de la base, la vérification est impossible : un refus. */
async function creditAndDisputeObstacles(userId: string): Promise<ErasureObstacles> {
  const [credits, disputed] = await Promise.all([
    supabaseAdmin.rpc("account_sale_unlock_credits", { p_user_id: userId }),
    userHasOpenPaymentDispute(userId),
  ]);
  const refusals: string[] = [];
  if (disputed) refusals.push(OPEN_DISPUTE);
  if (credits.error) {
    if ((credits.error as { code?: string }).code !== "PGRST202") throw credits.error;
    refusals.push("Crédits d'achat à l'unité non vérifiables.");
  } else if ((credits.data ?? 0) > 0) {
    refusals.push(
      `${credits.data} crédit(s) d'achat à l'unité non utilisé(s) : à régler avec le titulaire avant d'effacer.`,
    );
  }
  return { refusals, confirmations: [] };
}

/** Achats à l'unité. À la reprise (`since`), un achat antérieur n'arrête plus rien, sauf s'il peut encore être payé. */
async function purchaseObstacles(
  userId: string,
  purchases: readonly PurchaseRow[],
  now: Date,
  since: string | null,
): Promise<ErasureObstacles> {
  const recentPurchases = await listRecentPaidPurchases(userId, now);
  const refusals: string[] = [];
  const confirmations: string[] = [];
  const considered = since ? purchases.filter((row) => isMadeSince(row, since)) : purchases;
  const known = [...SETTLED_PURCHASE_STATES, "pending", "dispute_lost"];
  if (
    purchases.some((row) => isAwaitingPayment(row, now)) ||
    considered.some((row) => !known.includes(row.state))
  ) {
    refusals.push("Un achat à l'unité n'est pas terminé (paiement en attente ou litige).");
  }
  if (since && considered.some((row) => row.state === "paid" && !isDeductedPurchase(row))) {
    refusals.push(
      "Un achat a été fait depuis le début de l'effacement : le rembourser avant de reprendre.",
    );
  }
  const lost = considered.filter(({ state }) => state === "dispute_lost").length;
  if (lost) confirmations.push(`${lost} achat(s) à l'unité perdu(s) en litige.`);
  const abandoned = considered.filter(
    (row) => row.state === "pending" && !isAwaitingPayment(row, now),
  ).length;
  if (abandoned) {
    confirmations.push(
      `${abandoned} achat(s) à l'unité resté(s) sans paiement connu après l'expiration de la page de paiement : vérifier chez Stripe qu'aucun paiement n'a été reçu.`,
    );
  }
  const inPeriod = recentPurchases.filter((purchase) =>
    withinWithdrawalDisplay(purchase.paidAt, now),
  );
  const deducted = inPeriod.filter((purchase) => purchase.deducted).length;
  const withdrawable = inPeriod.length - deducted;
  if (withdrawable) {
    refusals.push(
      `${withdrawable} achat(s) à l'unité encore dans le délai de rétractation (calcul prudent, marge de 24 heures comprise) : attendre la fin de ce délai.`,
    );
  }
  if (deducted) {
    refusals.push(
      `${deducted} achat(s) à l'unité récent(s) déduit(s) du premier mois d'un abonnement : la rétractation de cet abonnement reste possible.`,
    );
  }
  return { refusals, confirmations };
}

/**
 * Ce qui s'oppose à l'effacement d'un compte, par le bouton de Conformité comme après l'accord du propriétaire ;
 * chaque motif est montré tel quel à l'opérateur. Lève si la base ou Stripe ne répond pas : une vérification
 * impossible n'est jamais un motif à confirmer. `since` (reprise par le bouton) : heure des contrôles qui ont précédé les
 * premières suppressions dans la base. Les mêmes règles s'appliquent, mais ce qui était réglé ou confirmé à cette
 * heure ne compte plus : l'effacement doit pouvoir se terminer.
 */
export async function accountErasureObstacles({
  requestId,
  userId,
  since,
}: {
  requestId: string;
  userId: string;
  since: string | null;
}): Promise<ErasureObstacles> {
  const now = new Date();
  const purchases = await readPurchases(userId);
  return merged(
    await Promise.all([
      roleObstacles(userId),
      stripeObstacles(userId, purchases),
      otherRequestObstacles(requestId, userId),
      subscriptionObstacles(userId, now, since),
      purchaseObstacles(userId, purchases, now, since),
      ...(since ? [] : [creditAndDisputeObstacles(userId)]),
    ]),
  );
}

import "server-only";
import type Stripe from "stripe";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { userHasOpenPaymentDispute } from "@/lib/billing-dispute-collection";
import {
  findStripeCustomersOfAccount,
  getStripe,
  isStripeResourceMissing,
  listCustomerSubscriptions,
  stripeSubscriptionTerminated,
} from "@/lib/billing-stripe";
import { asRecord, stringValue } from "@/lib/guards";
import {
  OPEN_PRIVACY_REQUEST_STATUSES,
  privacyRequestTypeLabel,
} from "@/lib/privacy-request-types";
import {
  hasLiveDeductionReservation,
  isCheckoutReservationLive,
} from "@/lib/withdrawable-contracts";

/** États d'un achat à l'unité où plus aucun paiement n'est en jeu (`expired` : jamais payé). */
const SETTLED_PURCHASE_STATES = ["paid", "refunded", "expired"];
const ENDED_SUBSCRIPTION_STATUSES = ["cancelled", "expired"];

/**
 * Clients Stripe du compte : celui de l'abonnement (`user_subscriptions`) et ceux que la recherche par
 * métadonnée `user_id` retrouve (achats à l'unité : la base n'en garde pas l'identifiant).
 */
export async function stripeCustomerIdsOfAccount(
  stripe: Stripe,
  userId: string,
): Promise<Set<string>> {
  const { data, error } = await supabaseAdmin
    .from("user_subscriptions")
    .select("stripe_customer_id")
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw error;
  const found = await findStripeCustomersOfAccount(stripe, userId);
  return new Set([
    ...(data?.stripe_customer_id ? [data.stripe_customer_id] : []),
    ...found.map((customer) => customer.id),
  ]);
}

/** Remboursement en cours, ou échoué sans qu'un autre l'ait suivi : la somme n'est pas revenue à la personne. */
function hasUnsettledRefund(charge: Stripe.Charge): boolean {
  const refunds = (charge.refunds?.data ?? []).filter(({ status }) => status !== "canceled");
  const lastSuccess = Math.max(
    0,
    ...refunds.filter(({ status }) => status === "succeeded").map(({ created }) => created),
  );
  return refunds.some(
    ({ status, created }) =>
      status !== "succeeded" && (status !== "failed" || created >= lastSuccess),
  );
}

/** Ce qui est encore en jeu chez Stripe, que la base peut ignorer. */
async function stripeObstacles(userId: string): Promise<string[]> {
  const stripe = getStripe();
  const obstacles = new Set<string>();
  for (const customerId of await stripeCustomerIdsOfAccount(stripe, userId)) {
    try {
      const subscriptions = await listCustomerSubscriptions(stripe, customerId);
      if (subscriptions.some(({ status }) => !stripeSubscriptionTerminated(status))) {
        obstacles.add("Un abonnement n'est pas terminé chez Stripe.");
      }
      // Une facture abandonnée par l'opérateur (`uncollectible`) n'est plus à régler.
      const openInvoices = await stripe.invoices.list({
        customer: customerId,
        status: "open",
        limit: 1,
      });
      if (openInvoices.data.length) obstacles.add("Une facture n'est pas réglée chez Stripe.");
      for await (const charge of stripe.charges.list({
        customer: customerId,
        limit: 100,
        expand: ["data.refunds"],
      })) {
        if (hasUnsettledRefund(charge)) {
          obstacles.add("Un remboursement n'a pas abouti chez Stripe (en cours ou échoué).");
        }
      }
    } catch (error) {
      // Client déjà supprimé chez Stripe : plus rien à y lire.
      if (!isStripeResourceMissing(error)) throw error;
    }
  }
  return [...obstacles];
}

/**
 * Ce qui interdit d'effacer un compte sans qu'un administrateur l'ait sous les yeux, en plus des contrôles du
 * bouton : dans le doute, un motif. Vide quand rien ne s'y oppose ; lève si la base ou Stripe ne répond pas.
 * `erasureStarted` : un effacement de ce compte a déjà commencé, son profil a pu disparaître.
 */
export async function unattendedErasureObstacles({
  requestId,
  userId,
  erasureStarted,
}: {
  requestId: string;
  userId: string;
  erasureStarted: boolean;
}): Promise<string[]> {
  const [profile, subscription, purchases, otherRequests, accessGrants, disputed, atStripe] =
    await Promise.all([
      supabaseAdmin.from("user_profiles").select("user_role").eq("user_id", userId).maybeSingle(),
      supabaseAdmin
        .from("user_subscriptions")
        .select("status,stripe_subscription_id,metadata")
        .eq("user_id", userId)
        .maybeSingle(),
      supabaseAdmin
        .from("sale_unlock_purchases")
        .select("state,deduction_reserved_token,deduction_reserved_at")
        .eq("user_id", userId),
      supabaseAdmin
        .from("data_subject_requests")
        .select("request_type")
        .eq("user_id", userId)
        .neq("id", requestId)
        .in("status", OPEN_PRIVACY_REQUEST_STATUSES),
      supabaseAdmin
        .from("stripe_checkout_access_grants")
        .select("access_end")
        .eq("user_id", userId)
        .gt("access_end", new Date().toISOString())
        .limit(1),
      userHasOpenPaymentDispute(userId),
      stripeObstacles(userId),
    ]);
  for (const { error } of [profile, subscription, purchases, otherRequests, accessGrants]) {
    if (error) throw error;
  }

  const obstacles: string[] = [];
  if (!profile.data?.user_role && !erasureStarted) {
    obstacles.push("Le rôle de ce compte est inconnu : son profil est absent.");
  }
  obstacles.push(...atStripe);
  if (accessGrants.data?.length) obstacles.push("Un accès payé d'avance est encore ouvert.");
  if (disputed) obstacles.push("Un paiement est contesté auprès de la banque.");
  if (
    subscription.data?.stripe_subscription_id &&
    !ENDED_SUBSCRIPTION_STATUSES.includes(subscription.data.status)
  ) {
    obstacles.push("L'abonnement enregistré n'est pas terminé.");
  }
  const { analyse_checkout_reserved_at: checkoutReservedAt } = asRecord(
    subscription.data?.metadata,
  );
  if (isCheckoutReservationLive(stringValue(checkoutReservedAt))) {
    obstacles.push("Un paiement d'abonnement est ouvert.");
  }
  if (
    purchases.data?.some(
      (purchase) =>
        !SETTLED_PURCHASE_STATES.includes(purchase.state) || hasLiveDeductionReservation(purchase),
    )
  ) {
    obstacles.push("Un achat à l'unité n'est pas terminé (paiement en attente ou litige).");
  }
  if (otherRequests.data?.length) {
    const types = [
      ...new Set(otherRequests.data.map((row) => privacyRequestTypeLabel(row.request_type))),
    ];
    obstacles.push(
      `Une autre demande de ce compte est ouverte (${types.join(", ")}) : la traiter avant d'effacer.`,
    );
  }
  return obstacles;
}

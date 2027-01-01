import "server-only";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { ANALYSIS_CHECKOUT_EXPIRY_MINUTES } from "@/lib/analysis-offer";
import {
  ANALYSIS_ACCEPTANCE_PURPOSE,
  withdrawalWaiverAcknowledged,
} from "@/lib/commercial-acceptance";
import { asRecord, stringValue } from "@/lib/guards";
import { WITHDRAWAL_LOOKBACK_DAYS } from "@/lib/withdrawal-period";

/*
 * Lectures des contrats qu'une rétractation peut viser (abonnement Analyse, achats à l'unité récents) et
 * des faits qui les qualifient (accès fourni, renonciation cochée, déduction d'un abonnement). Partagées
 * par la page « Renoncer au contrat », l'écran de l'opérateur et la garde avant effacement.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Achat à l'unité déduit du premier mois d'un abonnement (`settle_unit_purchase_deduction`, migration
 * 20261122100000) : il reste `paid`, mais son prix a déjà été rendu par la remise. Il n'est plus un
 * crédit (même condition que `app_private.sale_unlock_credit_purchases`) ni remboursable seul.
 */
export function isDeductedPurchase(purchase: {
  deducted_checkout_session_id?: string | null;
}): boolean {
  return Boolean(purchase.deducted_checkout_session_id);
}

/** Un checkout d'abonnement réservé à cette date peut-il encore être payé ? */
export function isCheckoutReservationLive(
  reservedAt: string | null | undefined,
  now: Date = new Date(),
): boolean {
  if (!reservedAt) return false;
  return Date.parse(reservedAt) > now.getTime() - ANALYSIS_CHECKOUT_EXPIRY_MINUTES * 60_000;
}

/**
 * Achat réservé par un checkout d'abonnement encore ouvert (`reserve_unit_purchase_deduction` : une
 * réservation vit `ANALYSIS_CHECKOUT_EXPIRY_MINUTES` minutes). Le rembourser maintenant laisserait la
 * déduction se régler sur un achat remboursé.
 */
export function hasLiveDeductionReservation(
  purchase: { deduction_reserved_token?: string | null; deduction_reserved_at?: string | null },
  now: Date = new Date(),
): boolean {
  return Boolean(
    purchase.deduction_reserved_token &&
    isCheckoutReservationLive(purchase.deduction_reserved_at, now),
  );
}

/** Achat à l'unité payé, candidat à une rétractation (son délai se lit dans `withdrawal-period.ts`). */
type RecentPaidPurchase = {
  id: string;
  paidAt: string;
  amountCents: number;
  currency: string;
  saleId: string | null;
  /** Acceptation commerciale de l'achat (preuve de la renonciation cochée avant le paiement). */
  acceptanceId: string | null;
  /** Déduit du premier mois d'un abonnement (`isDeductedPurchase`). */
  deducted: boolean;
};

/**
 * Achats à l'unité `paid` du compte payés depuis `WITHDRAWAL_LOOKBACK_DAYS` jours au plus, du plus récent
 * au plus ancien, sans limite de nombre. Chaque appelant applique ensuite la fin d'affichage du délai
 * (`withinWithdrawalDisplay`).
 */
export async function listRecentPaidPurchases(
  userId: string,
  now: Date = new Date(),
): Promise<RecentPaidPurchase[]> {
  const since = new Date(now.getTime() - WITHDRAWAL_LOOKBACK_DAYS * DAY_MS).toISOString();
  const { data, error } = await supabaseAdmin
    .from("sale_unlock_purchases")
    .select(
      "id,paid_at,amount_cents,currency,sale_id,commercial_acceptance_id,deducted_checkout_session_id",
    )
    .eq("user_id", userId)
    .eq("state", "paid")
    .gt("paid_at", since)
    .order("paid_at", { ascending: false });
  if (error) throw error;
  // La base impose `paid_at` à un achat payé (contrainte `sale_unlock_purchases_paid_check`).
  return (data ?? []).flatMap((row) =>
    row.paid_at
      ? [
          {
            id: row.id,
            paidAt: row.paid_at,
            amountCents: row.amount_cents,
            currency: row.currency,
            saleId: row.sale_id,
            acceptanceId: row.commercial_acceptance_id,
            deducted: isDeductedPurchase(row),
          },
        ]
      : [],
  );
}

/**
 * Achats dont une vente a été ouverte : une ligne de `user_sale_unlocks` les désigne (vente achetée, ou
 * crédit utilisé). Même définition pour la page et pour l'écran de l'opérateur.
 */
export async function purchasesWithAccessProvided(
  purchaseIds: readonly string[],
): Promise<Set<string>> {
  if (!purchaseIds.length) return new Set();
  const { data, error } = await supabaseAdmin
    .from("user_sale_unlocks")
    .select("purchase_id")
    .in("purchase_id", [...purchaseIds]);
  if (error) throw error;
  return new Set((data ?? []).flatMap((row) => (row.purchase_id ? [row.purchase_id] : [])));
}

/**
 * Acceptations commerciales dont la renonciation expresse au droit de rétractation a été cochée avant le
 * paiement (`withdrawalWaiverAcknowledged`). Une acceptation absente ou sans cette renonciation n'y est pas.
 */
export async function acceptancesWithWaiverAcknowledged(
  acceptanceIds: readonly string[],
): Promise<Set<string>> {
  if (!acceptanceIds.length) return new Set();
  const { data, error } = await supabaseAdmin
    .from("commercial_acceptances")
    .select("id,evidence")
    .in("id", [...acceptanceIds]);
  if (error) throw error;
  return new Set(
    (data ?? []).flatMap((row) => (withdrawalWaiverAcknowledged(row.evidence) ? [row.id] : [])),
  );
}

/** Le plus tardif des horodatages lisibles, ou `null`. */
function latestInstant(values: readonly unknown[]): string | null {
  let latest: { value: string; time: number } | null = null;
  for (const value of values) {
    const text = stringValue(value);
    const time = text ? Date.parse(text) : Number.NaN;
    if (text && !Number.isNaN(time) && (!latest || time > latest.time))
      latest = { value: text, time };
  }
  return latest?.value ?? null;
}

/** L'abonnement Analyse d'un compte chez Stripe, candidat à une rétractation. */
export type AnalysisSubscriptionContract = {
  stripeSubscriptionId: string;
  /**
   * Conclusion : le plus tardif des horodatages disponibles (création de l'abonnement chez Stripe,
   * paiement confirmé d'une souscription) ; `null` si aucun n'est lisible.
   */
  subscribedAt: string | null;
  /** Checkout payé de CET abonnement ; `null` si aucun n'est connu, celui d'un abonnement précédent compris. */
  checkoutSessionId: string | null;
  metadata: Record<string, unknown>;
};

/** Les deux instants viennent de deux objets Stripe, dont l'ordre n'est pas garanti à la seconde. */
const PAYMENT_BEFORE_SUBSCRIPTION_TOLERANCE_MS = 5 * 60_000;

/** L'abonnement Analyse du compte, s'il en a un chez Stripe ; `null` sinon. */
export async function readAnalysisSubscriptionContract(
  userId: string,
): Promise<AnalysisSubscriptionContract | null> {
  const [subscription, acceptances] = await Promise.all([
    supabaseAdmin
      .from("user_subscriptions")
      .select("stripe_subscription_id,metadata")
      .eq("user_id", userId)
      .maybeSingle(),
    supabaseAdmin
      .from("commercial_acceptances")
      .select("id")
      .eq("user_id", userId)
      .eq("purpose", ANALYSIS_ACCEPTANCE_PURPOSE),
  ]);
  if (subscription.error) throw subscription.error;
  if (acceptances.error) throw acceptances.error;
  if (!subscription.data?.stripe_subscription_id) return null;
  const acceptanceIds = (acceptances.data ?? []).map((row) => row.id);
  const deliveries = acceptanceIds.length
    ? await supabaseAdmin
        .from("commercial_confirmation_deliveries")
        .select("paid_at,checkout_session_id")
        .in("acceptance_id", acceptanceIds)
    : { data: [], error: null };
  if (deliveries.error) throw deliveries.error;
  const metadata = asRecord(subscription.data.metadata);
  const paidCheckouts = deliveries.data ?? [];
  const lastPaidAt = latestInstant(paidCheckouts.map((row) => row.paid_at));
  // Un paiement nettement antérieur à la création de l'abonnement est celui d'un autre abonnement.
  const createdAt = Date.parse(stringValue(metadata.stripe_subscription_created_at) ?? "");
  const currentCheckout = paidCheckouts.find(
    (row) =>
      row.paid_at === lastPaidAt &&
      !(Date.parse(row.paid_at) < createdAt - PAYMENT_BEFORE_SUBSCRIPTION_TOLERANCE_MS),
  );
  return {
    stripeSubscriptionId: subscription.data.stripe_subscription_id,
    subscribedAt: latestInstant([metadata.stripe_subscription_created_at, lastPaidAt]),
    checkoutSessionId: currentCheckout?.checkout_session_id ?? null,
    metadata,
  };
}

/**
 * Un achat à l'unité a-t-il été déduit du premier mois de CET abonnement ? La déduction d'un abonnement
 * précédent du même compte ne compte pas.
 */
export async function hasPurchaseDeductedFrom(
  contract: Pick<AnalysisSubscriptionContract, "checkoutSessionId"> | null,
): Promise<boolean> {
  if (!contract?.checkoutSessionId) return false;
  const { data, error } = await supabaseAdmin
    .from("sale_unlock_purchases")
    .select("id")
    .eq("deducted_checkout_session_id", contract.checkoutSessionId)
    .limit(1);
  if (error) throw error;
  return data.length > 0;
}

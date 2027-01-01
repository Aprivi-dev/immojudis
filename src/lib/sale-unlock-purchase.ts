import "server-only";
import { z } from "zod";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { ANALYSIS_RECURRING_PRICE_CENTS } from "@/lib/analysis-offer";
import { parseStored } from "@/lib/api-error-detail";
import type { StripePaymentState } from "@/lib/billing-stripe";
import { chunks } from "@/lib/chunks";
import {
  SALE_UNLOCK_PURCHASE_REFUSAL_CODES,
  type SaleUnlockCheckoutRefusal,
  type SaleUnlockPurchaseRefusalCode,
} from "@/lib/sale-unlock-checkout-contract";

/**
 * Achat du déblocage d'une vente à l'unité : les appels à la base (lot 3, 15/11/2026). La base
 * décide de tout (réservation, accord, crédit, déduction sur le premier mois) sous verrou ; ce
 * module ne fait que l'appeler avec le client de service. Aucun appel Stripe ici : la session et le
 * traitement des événements d'un achat sont dans `billing-sale-unlock.ts`.
 *
 * Fonctions et table : migration `20261122100000_sale_unlock_purchases.sql`.
 */

type RpcError = { message?: string; code?: string; details?: string | null };

function rpcFailure(error: RpcError, fallback: string): Error {
  return new Error(error.message || fallback);
}

const REFUSAL_MESSAGES: Record<SaleUnlockPurchaseRefusalCode, string> = {
  analysis_access: "Votre offre Analyse donne déjà accès à toutes les ventes.",
  free_unlock_available:
    "Votre compte peut encore débloquer une vente gratuitement : utilisez d’abord ce déblocage.",
  credit_available:
    "Vous avez un crédit de déblocage : utilisez-le pour débloquer cette vente sans payer.",
  already_unlocked: "Cette vente est déjà débloquée sur votre compte.",
  sale_not_unlockable: "Cette vente n’est plus débloquable.",
};

/** Refus de la base, rendu en 409 par la route avec `refusal` pour corps. */
export class SaleUnlockPurchaseRefusedError extends Error {
  readonly code: SaleUnlockPurchaseRefusalCode;
  /** Corps du 409 : message écrit pour le client et code du refus. */
  readonly refusal: SaleUnlockCheckoutRefusal;

  constructor(code: SaleUnlockPurchaseRefusalCode) {
    super(REFUSAL_MESSAGES[code]);
    this.name = "SaleUnlockPurchaseRefusedError";
    this.code = code;
    this.refusal = { error: REFUSAL_MESSAGES[code], code };
  }
}

function refusalCode(error: RpcError): SaleUnlockPurchaseRefusalCode | null {
  const detail = error.details?.trim();
  return (SALE_UNLOCK_PURCHASE_REFUSAL_CODES as readonly string[]).includes(detail ?? "")
    ? (detail as SaleUnlockPurchaseRefusalCode)
    : null;
}

const reservationSchema = z.object({
  purchase_id: z.string().guid(),
  existing_session_id: z.string().nullable(),
});

/**
 * Réserve l'achat (ou retrouve la réservation en attente du compte pour cette vente). Un refus de la
 * base lève `SaleUnlockPurchaseRefusedError`.
 */
export async function reserveSaleUnlockPurchase(
  userId: string,
  saleId: string,
): Promise<{ purchaseId: string; existingSessionId: string | null }> {
  const { data, error } = await supabaseAdmin.rpc("reserve_sale_unlock_purchase", {
    p_user_id: userId,
    p_sale_id: saleId,
  });
  if (error) {
    const code = refusalCode(error);
    if (code) throw new SaleUnlockPurchaseRefusedError(code);
    throw rpcFailure(error, "Sale unlock purchase reservation failed.");
  }
  const row = parseStored(
    reservationSchema,
    Array.isArray(data) ? data[0] : data,
    "réservation d'achat",
  );
  return { purchaseId: row.purchase_id, existingSessionId: row.existing_session_id };
}

/**
 * Rattache la session (et la preuve d'acceptation) à l'achat en attente. Faux : l'achat n'est plus en
 * attente ou porte déjà une autre session ; l'appelant expire alors la sienne.
 */
export async function attachSaleUnlockCheckout(
  purchaseId: string,
  checkoutSessionId: string,
  commercialAcceptanceId: string,
): Promise<boolean> {
  const { data, error } = await supabaseAdmin.rpc("attach_sale_unlock_checkout", {
    p_purchase_id: purchaseId,
    p_checkout_session_id: checkoutSessionId,
    p_commercial_acceptance_id: commercialAcceptanceId,
  });
  if (error) throw rpcFailure(error, "Sale unlock checkout attachment failed.");
  return data === true;
}

const grantSchema = z.object({
  granted: z.boolean(),
  outcome: z.enum(["unlocked", "credit"]).nullable(),
});

export type SaleUnlockGrant = z.infer<typeof grantSchema>;

/**
 * La base refuse le paiement pour cet achat (autre compte, autre vente, autre session, autre montant)
 * ou ne connaît pas l'achat : refus définitif, que rejouer l'événement ne changerait pas.
 */
export class SaleUnlockGrantRefusedError extends Error {
  constructor(
    message: string,
    /** `sale_unlock_purchase_mismatch`, ou `P0002` pour un achat inconnu. */
    readonly code: string,
  ) {
    super(message);
    this.name = "SaleUnlockGrantRefusedError";
  }
}

/** Paiement d'un achat à l'unité, tel que la session Checkout payée le décrit. */
type SaleUnlockPayment = {
  purchaseId: string;
  userId: string;
  saleId: string;
  checkoutSessionId: string;
  paymentIntentId: string;
  amountCents: number;
  currency: string;
  eventId: string;
  paidAt: string;
};

/** Arguments communs aux deux fonctions de la base qui enregistrent un paiement. */
const paymentArgs = (payment: SaleUnlockPayment) => ({
  p_purchase_id: payment.purchaseId,
  p_user_id: payment.userId,
  p_sale_id: payment.saleId,
  p_checkout_session_id: payment.checkoutSessionId,
  p_payment_intent_id: payment.paymentIntentId,
  p_amount_cents: payment.amountCents,
  p_currency: payment.currency,
  p_event_id: payment.eventId,
  p_paid_at: payment.paidAt,
});

/**
 * Refus définitif de la base : `SaleUnlockGrantRefusedError` ; toute autre erreur se propage (le webhook
 * est rejoué).
 */
function paymentFailure(error: RpcError): Error {
  const refusal = [error.details, error.code].find(
    (code) => code === "sale_unlock_purchase_mismatch" || code === "P0002",
  );
  return refusal
    ? new SaleUnlockGrantRefusedError(error.message || "Sale unlock grant refused.", refusal)
    : rpcFailure(error, "Sale unlock grant failed.");
}

/**
 * Accorde l'achat payé : déblocage de la vente, ou crédit si elle n'est plus débloquable. Idempotent :
 * un paiement déjà appliqué répond la même chose sans rien écrire.
 */
export async function grantPurchasedSaleUnlock(
  payment: SaleUnlockPayment,
): Promise<SaleUnlockGrant> {
  const { data, error } = await supabaseAdmin.rpc(
    "grant_purchased_sale_unlock",
    paymentArgs(payment),
  );
  if (error) throw paymentFailure(error);
  const row = Array.isArray(data) ? data[0] : data;
  return row
    ? parseStored(grantSchema, row, "déblocage acheté")
    : { granted: false, outcome: null };
}

/**
 * Paiement déjà remboursé en totalité ou contesté chez Stripe : mêmes contrôles que l'accord, mais l'achat
 * passe à `state`, qui n'ouvre ni vente ni crédit. Faux quand il était déjà dans un état définitif ou plus
 * récent.
 */
export async function recordReversedSaleUnlockPurchase(
  payment: SaleUnlockPayment,
  state: Exclude<StripePaymentState, "paid">,
): Promise<boolean> {
  const { data, error } = await supabaseAdmin.rpc("record_reversed_sale_unlock_purchase", {
    ...paymentArgs(payment),
    p_state: state,
  });
  if (error) throw paymentFailure(error);
  return data === true;
}

/**
 * Session d'achat expirée sans paiement : l'achat en attente de cette session passe à `expired`, et
 * le compte peut réserver de nouveau. Vrai quand un achat a été expiré.
 */
export async function expireSaleUnlockPurchase(checkoutSessionId: string): Promise<boolean> {
  const { data, error } = await supabaseAdmin.rpc("expire_sale_unlock_purchase", {
    p_checkout_session_id: checkoutSessionId,
  });
  if (error) throw rpcFailure(error, "Sale unlock purchase expiry failed.");
  return data === true;
}

/** Remboursement ou litige d'un paiement unitaire : jamais l'abonnement (`user_subscriptions`). */
export async function recordSaleUnlockPaymentState(args: {
  paymentIntentId: string;
  state: StripePaymentState;
  eventId: string;
  eventCreated: number;
}): Promise<boolean> {
  const { data, error } = await supabaseAdmin.rpc("record_sale_unlock_payment_state", {
    p_payment_intent_id: args.paymentIntentId,
    p_state: args.state,
    p_event_id: args.eventId,
    p_event_created: args.eventCreated,
  });
  if (error) throw rpcFailure(error, "Sale unlock payment state failed.");
  return data === true;
}

/** Commande d'un achat payé, pour sa confirmation ; `null` sans compte ni acceptation rattachés. */
export async function paidSaleUnlockOrder(paymentIntentId: string): Promise<{
  acceptanceId: string;
  checkoutSessionId: string;
  userId: string;
  paidAt: string;
} | null> {
  const { data, error } = await supabaseAdmin
    .from("sale_unlock_purchases")
    .select("commercial_acceptance_id,checkout_session_id,user_id,paid_at")
    .eq("payment_intent_id", paymentIntentId)
    .eq("state", "paid")
    .maybeSingle();
  if (error) throw rpcFailure(error, "Paid sale unlock purchase read failed.");
  if (
    !data?.commercial_acceptance_id ||
    !data.checkout_session_id ||
    !data.user_id ||
    !data.paid_at
  ) {
    return null;
  }
  return {
    acceptanceId: data.commercial_acceptance_id,
    checkoutSessionId: data.checkout_session_id,
    userId: data.user_id,
    paidAt: data.paid_at,
  };
}

/**
 * États définitifs d'un paiement dont l'accès est retiré. Un litige ouvert n'en fait pas partie : il peut être
 * gagné, et le paiement redevient alors acquis.
 */
export const REVOKED_PAYMENT_STATES: readonly StripePaymentState[] = ["refunded", "dispute_lost"];

/**
 * Parmi ces sessions Checkout, celles d'un achat à l'unité dont l'accès a été retiré définitivement. L'erreur
 * levée ne garde que le message et le code : `details` et `hint` peuvent citer des valeurs de lignes.
 */
export async function revokedSaleUnlockSessions(
  checkoutSessionIds: string[],
): Promise<ReadonlySet<string | null>> {
  const revoked = new Set<string | null>();
  for (const chunk of chunks(checkoutSessionIds)) {
    const { data, error } = await supabaseAdmin
      .from("sale_unlock_purchases")
      .select("checkout_session_id")
      .in("checkout_session_id", chunk)
      .in("state", REVOKED_PAYMENT_STATES);
    if (error) {
      throw Object.assign(rpcFailure(error, "Revoked sale unlock purchases read failed."), {
        code: error.code,
      });
    }
    for (const purchase of data) revoked.add(purchase.checkout_session_id);
  }
  return revoked;
}

const deductionCentsSchema = z.number().int().nonnegative();

/**
 * Réserve, pour le checkout d'abonnement de jeton `token`, la déduction des achats à l'unité payés
 * depuis moins de 30 jours. Rend le montant en centimes (0 : rien à déduire), plafonné au prix du
 * premier mois.
 */
export async function reserveUnitPurchaseDeduction(
  userId: string,
  token: string,
  now: Date,
): Promise<number> {
  const { data, error } = await supabaseAdmin.rpc("reserve_unit_purchase_deduction", {
    p_user_id: userId,
    p_token: token,
    p_now: now.toISOString(),
  });
  if (error) throw rpcFailure(error, "Unit purchase deduction reservation failed.");
  const amount = parseStored(deductionCentsSchema, data ?? 0, "déduction des achats");
  return Math.min(amount, ANALYSIS_RECURRING_PRICE_CENTS);
}

/**
 * Checkout d'abonnement payé : la déduction réservée est acquise. Rend ce que la base a réellement
 * réglé pour cette session (achats encore payés), plafonné au prix du premier mois.
 */
export async function settleUnitPurchaseDeduction(
  token: string,
  checkoutSessionId: string,
): Promise<number> {
  const { data, error } = await supabaseAdmin.rpc("settle_unit_purchase_deduction", {
    p_token: token,
    p_checkout_session_id: checkoutSessionId,
  });
  if (error) throw rpcFailure(error, "Unit purchase deduction settlement failed.");
  return parseStored(deductionCentsSchema, data ?? 0, "déduction des achats");
}

/** Checkout d'abonnement expiré ou abandonné : la déduction réservée est rendue. */
export async function releaseUnitPurchaseDeduction(token: string): Promise<void> {
  const { error } = await supabaseAdmin.rpc("release_unit_purchase_deduction", { p_token: token });
  if (error) throw rpcFailure(error, "Unit purchase deduction release failed.");
}

/**
 * Aperçu, en lecture seule, de ce que `reserveUnitPurchaseDeduction` déduirait maintenant : la base
 * applique la même règle aux deux.
 */
export async function previewUnitPurchaseDeductionCents(
  userId: string,
  now: Date = new Date(),
): Promise<number> {
  const { data, error } = await supabaseAdmin.rpc("preview_unit_purchase_deduction", {
    p_user_id: userId,
    p_now: now.toISOString(),
  });
  if (error) throw rpcFailure(error, "Unit purchase deduction preview failed.");
  const amount = parseStored(deductionCentsSchema, data, "aperçu de la déduction");
  return Math.min(amount, ANALYSIS_RECURRING_PRICE_CENTS);
}

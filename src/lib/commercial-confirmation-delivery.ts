import "server-only";
import { createHash } from "node:crypto";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import type { Database } from "@/integrations/supabase/types";
import { SALE_UNLOCK_OFFER_CODE } from "@/lib/analysis-offer";
import {
  getStripe,
  invoicePaymentSettled,
  PAYMENT_READ_OPTIONS,
  readStripePaymentState,
  stripeObjectId,
  stripeSubscriptionTerminated,
} from "@/lib/billing-stripe";
import { isCertainResendRefusal, resendLimit, ResendRejectedError } from "@/lib/resend-limits";
import { errorCode } from "@/lib/log-error-code";
import { REVOKED_PAYMENT_STATES, revokedSaleUnlockSessions } from "@/lib/sale-unlock-purchase";

/**
 * Suivi d'envoi des confirmations de commande (`commercial_confirmation_deliveries`) : une ligne par
 * acceptation, ouverte avant toute lecture, pour qu'aucune panne ne perde l'email sans trace.
 *
 * - `failed` : l'email n'est pas parti, c'est certain. Il peut être renvoyé à tout moment.
 * - `pending` : l'envoi a été tenté et son issue est inconnue (pas de réponse de Resend, ou trace
 *   du succès refusée par la base). Il n'est renvoyé que pendant `SAFE_RESEND_WINDOW_MS`.
 * - `sent` : l'email est parti. Plus rien n'est envoyé.
 *
 * `attempt_count` compte les essais ; une limite de Resend (quota, débit) ou une préparation remise à plus tard
 * (`ConfirmationPostponedError`) n'en consomme pas, la relance suivante reprend l'email.
 */
type DeliveryUpdate = Database["public"]["Tables"]["commercial_confirmation_deliveries"]["Update"];

/**
 * - `failed` : rien à relancer tout de suite. Pas parti et tracé (la relance quotidienne le reprend), à
 *   vérifier à la main, ou plus rien à confirmer (`ConfirmationAbandonedError`).
 * - `unverified` : issue inconnue, à relancer sans attendre, tant que Resend reconnaît l'envoi.
 */
export type ConfirmationOutcome = "sent" | "failed" | "unverified";

const HOUR_MS = 60 * 60_000;

/**
 * Resend reconnaît une clé d'idempotence pendant 24 heures : d'ici là, renvoyer rend le premier envoi
 * au lieu d'en faire un second. Compté depuis l'ouverture de la ligne, donc avant le premier envoi.
 */
const SAFE_RESEND_WINDOW_MS = 23 * HOUR_MS;

/** Une confirmation encore absente après ce délai a manqué les relances : elle alerte. */
const OVERDUE_AFTER_MS = 24 * HOUR_MS;

const MAX_ATTEMPTS = 8;

/** L'email ne peut pas être préparé, pour une raison connue ; le message est enregistré tel quel. */
export class ConfirmationNotSendableError extends Error {}

/**
 * Il n'y a plus rien à confirmer, même si l'email est peut-être déjà parti : compte supprimé, ou achat dont
 * l'accès a été retiré. La ligne garde son statut et ses essais sont épuisés d'un coup.
 */
export class ConfirmationAbandonedError extends ConfirmationNotSendableError {}

/** L'email est peut-être dû, mais un service externe ne permet pas de le dire maintenant : à reprendre plus tard. */
export class ConfirmationPostponedError extends ConfirmationNotSendableError {}

/** Essais comptés après cet échec, sur une ligne qui en comptait `previous`. */
function attemptsAfter(error: unknown, previous: number): number {
  if (error instanceof ConfirmationAbandonedError) return Math.max(previous + 1, MAX_ATTEMPTS);
  const free = resendLimit(error) !== null || error instanceof ConfirmationPostponedError;
  return free ? previous : previous + 1;
}

/** Remboursement total ou litige perdu : écrit sur la ligne, que `listOverdueConfirmations` relit. */
const ORDER_REVOKED_MESSAGE = "Achat remboursé ou perdu en litige : accès retiré.";

export class OrderRevokedError extends ConfirmationAbandonedError {
  constructor() {
    super(ORDER_REVOKED_MESSAGE);
  }
}

export type ConfirmationOrder = {
  acceptanceId: string;
  checkoutSessionId: string;
  paidAt: string;
};

/**
 * Envoie la confirmation d'une commande, une seule fois. `prepare` lit et compose l'email sans rien
 * envoyer ; `send` doit porter une clé d'idempotence propre à l'acceptation.
 *
 * Lève seulement quand la ligne de suivi n'a pas pu être ouverte : sans elle, aucune relance ne
 * retrouverait l'email, l'appelant doit faire rejouer la commande.
 */
export async function deliverConfirmationOnce(
  order: ConfirmationOrder,
  prepare: () => Promise<{ recipient: string; send: () => Promise<{ id: string | null }> }>,
): Promise<ConfirmationOutcome> {
  await openDelivery(order);
  const { data: previous, error: readError } = await supabaseAdmin
    .from("commercial_confirmation_deliveries")
    .select("attempt_count,status,created_at")
    .eq("acceptance_id", order.acceptanceId)
    .maybeSingle();
  if (readError || !previous) {
    logNotSent("read", readError);
    return "unverified";
  }
  if (previous.status === "sent") return "sent";
  const maybeSent = previous.status === "pending";
  if (maybeSent && Date.now() - Date.parse(previous.created_at) >= SAFE_RESEND_WINDOW_MS) {
    return "failed";
  }

  let email: Awaited<ReturnType<typeof prepare>>;
  try {
    email = await prepare();
  } catch (error) {
    const abandoned = error instanceof ConfirmationAbandonedError;
    if (!abandoned) logNotSent("prepare", error);
    await updateDelivery(order, previous.attempt_count, {
      attempt_count: attemptsAfter(error, previous.attempt_count),
      error_message:
        error instanceof ConfirmationNotSendableError
          ? error.message
          : `Préparation impossible (${errorCode(error)}).`,
    });
    return maybeSent && !abandoned ? "unverified" : "failed";
  }

  const attempt = previous.attempt_count + 1;
  // Écrit avant l'envoi : si la suite n'est jamais enregistrée, la ligne dit que l'email a pu partir.
  // Refusé quand une autre tentative a pris la ligne entre-temps.
  const claimed = await updateDelivery(order, previous.attempt_count, {
    status: "pending",
    attempt_count: attempt,
    recipient_hash: createHash("sha256").update(email.recipient.toLowerCase()).digest("hex"),
    error_message: null,
  });
  if (!claimed) return "unverified";

  try {
    const { id } = await email.send();
    const recorded = await updateDelivery(order, attempt, {
      status: "sent",
      provider_message_id: id,
      sent_at: new Date().toISOString(),
    });
    return recorded ? "sent" : "unverified";
  } catch (error) {
    logNotSent("send", error);
    const refused = !maybeSent && isCertainResendRefusal(error);
    const recorded = await updateDelivery(order, attempt, {
      status: refused ? "failed" : "pending",
      attempt_count: attemptsAfter(error, previous.attempt_count),
      // Jamais le texte du fournisseur : il peut citer l'adresse du client.
      error_message:
        error instanceof ResendRejectedError
          ? `Envoi refusé par Resend (${error.status}).`
          : `Envoi sans réponse (${errorCode(error)}).`,
    });
    return refused && recorded ? "failed" : "unverified";
  }
}

/** Ouvre la ligne de suivi si elle n'existe pas ; une ligne existante n'est jamais modifiée ici. */
async function openDelivery({
  acceptanceId,
  checkoutSessionId,
  paidAt,
}: ConfirmationOrder): Promise<void> {
  const { error } = await supabaseAdmin.from("commercial_confirmation_deliveries").upsert(
    {
      acceptance_id: acceptanceId,
      checkout_session_id: checkoutSessionId,
      paid_at: paidAt,
      status: "failed",
      attempt_count: 0,
    },
    { onConflict: "acceptance_id", ignoreDuplicates: true },
  );
  if (error) {
    throw new Error(
      `Suivi de la confirmation de commande impossible à ouvrir (${errorCode(error)}).`,
    );
  }
}

/** Écrit la ligne si elle en est toujours à la tentative `attempt` ; `false` si rien n'a été écrit. */
async function updateDelivery(
  { acceptanceId }: ConfirmationOrder,
  attempt: number,
  changes: DeliveryUpdate,
): Promise<boolean> {
  const { data, error } = await supabaseAdmin
    .from("commercial_confirmation_deliveries")
    .update(changes)
    .eq("acceptance_id", acceptanceId)
    .eq("attempt_count", attempt)
    .select("acceptance_id");
  if (error) logNotSent("record", error);
  return !error && data.length > 0;
}

/** Ni compte, ni adresse, ni message d'erreur : l'étape et le code suffisent, la ligne porte le reste. */
function logNotSent(step: "read" | "prepare" | "send" | "record", error: unknown): void {
  console.error(
    JSON.stringify({
      scope: "commercial-confirmation",
      level: "error",
      event: "not_confirmed",
      step,
      code: errorCode(error),
    }),
  );
}

/** Confirmations à relancer, les plus anciennes d'abord. Compte supprimé : plus de destinataire. */
export async function listRetryableConfirmations(
  limit: number,
  now: Date,
): Promise<Array<ConfirmationOrder & { userId: string }>> {
  const retryBefore = new Date(now.getTime() - 15 * 60_000).toISOString();
  const resendableSince = new Date(now.getTime() - SAFE_RESEND_WINDOW_MS).toISOString();
  const { data, error } = await supabaseAdmin
    .from("commercial_confirmation_deliveries")
    .select("acceptance_id,checkout_session_id,paid_at,commercial_acceptances!inner(user_id)")
    .not("commercial_acceptances.user_id", "is", null)
    .or(`status.eq.failed,and(status.eq.pending,created_at.gt.${resendableSince})`)
    .lt("attempt_count", MAX_ATTEMPTS)
    .lte("updated_at", retryBefore)
    .order("updated_at", { ascending: true })
    .limit(limit);
  if (error) throw error;
  return data.flatMap(({ commercial_acceptances: { user_id: userId }, ...row }) =>
    userId
      ? [
          {
            acceptanceId: row.acceptance_id,
            checkoutSessionId: row.checkout_session_id,
            paidAt: row.paid_at,
            userId,
          },
        ]
      : [],
  );
}

/** La commande d'un abonnement chez Stripe : son abonnement et les paiements qui ont réglé sa première facture. */
async function readSubscriptionOrder(checkoutSessionId: string) {
  const { invoice, subscription } = await getStripe().checkout.sessions.retrieve(
    checkoutSessionId,
    { expand: ["invoice.payments", "subscription"] },
    PAYMENT_READ_OPTIONS,
  );
  // Une première facture à 0 € n'a aucun paiement à rembourser.
  if (!invoice) return { subscription, paymentIntentIds: [] };
  if (typeof invoice === "string" || !invoice.payments) {
    throw new Error("Stripe checkout session: invoice payments not expanded.");
  }
  const paymentIntentIds = invoice.payments.data
    .filter(invoicePaymentSettled)
    .flatMap(({ payment }) => stripeObjectId(payment.payment_intent) ?? []);
  return { subscription, paymentIntentIds };
}

/**
 * La relance renonce à l'email : un paiement de la première facture est remboursé en totalité ou perdu en litige,
 * même règle que l'achat à l'unité (`REVOKED_PAYMENT_STATES`).
 */
export async function subscriptionOrderRevoked(checkoutSessionId: string): Promise<boolean> {
  const { paymentIntentIds } = await readSubscriptionOrder(checkoutSessionId);
  for (const id of paymentIntentIds) {
    if (REVOKED_PAYMENT_STATES.includes(await readStripePaymentState(id))) return true;
  }
  return false;
}

/**
 * L'alerte renonce à la confirmation : tous les paiements de la première facture sont retirés. Un remboursement
 * peut laisser l'abonnement en place (`billing-revocation.ts`) : il ne compte qu'une fois l'abonnement terminé.
 */
async function subscriptionOrderClosed(checkoutSessionId: string): Promise<boolean> {
  const { subscription, paymentIntentIds } = await readSubscriptionOrder(checkoutSessionId);
  const terminated =
    typeof subscription === "object" &&
    subscription !== null &&
    stripeSubscriptionTerminated(subscription.status);
  for (const id of paymentIntentIds) {
    const state = await readStripePaymentState(id);
    if (!REVOKED_PAYMENT_STATES.includes(state)) return false;
    if (state === "refunded" && !terminated) return false;
  }
  return paymentIntentIds.length > 0;
}

/** Abonnements relus chez Stripe par passage, en nombre et en temps ; au-delà, leur confirmation reste attendue. */
const MAX_SUBSCRIPTION_READS = 25;
const SUBSCRIPTION_READS_BUDGET_MS = 10_000;

/** Parmi ces sessions d'abonnement, celles dont la commande est close ; une session illisible n'y est pas. */
async function closedSubscriptionSessions(
  checkoutSessionIds: string[],
): Promise<ReadonlySet<string>> {
  const closed = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const budgetSpent = new Promise<"budget_spent">((resolve) => {
    timer = setTimeout(resolve, SUBSCRIPTION_READS_BUDGET_MS, "budget_spent");
  });
  try {
    for (const id of checkoutSessionIds.slice(0, MAX_SUBSCRIPTION_READS)) {
      try {
        const answer = await Promise.race([subscriptionOrderClosed(id), budgetSpent]);
        if (answer === "budget_spent") break;
        if (answer) closed.add(id);
      } catch (error) {
        logNotSent("read", error);
      }
    }
  } finally {
    clearTimeout(timer);
  }
  return closed;
}

/**
 * Confirmations encore attendues : pas envoyées, ou d'issue inconnue. Compte supprimé : plus de destinataire. Une
 * commande dont l'accès a été retiré n'attend plus la sienne : la relance l'a constaté, ou la base le dit pour un
 * achat à l'unité, Stripe pour un abonnement ; un état illisible n'écarte rien.
 */
async function awaitedConfirmations(createdBefore?: Date) {
  let query = supabaseAdmin
    .from("commercial_confirmation_deliveries")
    .select("checkout_session_id,error_message,commercial_acceptances!inner(user_id,offer_code)")
    .not("commercial_acceptances.user_id", "is", null)
    .neq("status", "sent")
    .order("created_at");
  if (createdBefore) query = query.lt("created_at", createdBefore.toISOString());
  const { data, error } = await query;
  if (error) throw error;
  const unsent = data.filter((row) => row.error_message !== ORDER_REVOKED_MESSAGE);
  const revoked = await revokedSaleUnlockSessions(
    unsent.map((row) => row.checkout_session_id),
  ).catch((revokedError: unknown): ReadonlySet<string | null> => {
    logNotSent("read", revokedError);
    return new Set();
  });
  const awaited = unsent.filter((row) => !revoked.has(row.checkout_session_id));
  const closedSubscriptions = await closedSubscriptionSessions(
    awaited
      .filter((row) => row.commercial_acceptances.offer_code !== SALE_UNLOCK_OFFER_CODE)
      .map((row) => row.checkout_session_id),
  );
  return awaited.filter((row) => !closedSubscriptions.has(row.checkout_session_id));
}

/**
 * Plus aucune confirmation n'est attendue, y compris parmi celles que la relance ne reprend pas (trop récentes,
 * d'issue inconnue, essais épuisés). `false` si la lecture échoue.
 */
export async function areAllConfirmationsSent(): Promise<boolean> {
  try {
    return (await awaitedConfirmations()).length === 0;
  } catch (error) {
    logNotSent("read", error);
    return false;
  }
}

/**
 * Confirmations toujours attendues un jour après la commande : mieux vaut en signaler une de trop que perdre tout le
 * rapprochement.
 */
export async function listOverdueConfirmations(
  now: Date,
): Promise<Array<{ checkoutSessionId: string; userId: string | null }>> {
  const overdue = await awaitedConfirmations(new Date(now.getTime() - OVERDUE_AFTER_MS));
  return overdue.map((row) => ({
    checkoutSessionId: row.checkout_session_id,
    userId: row.commercial_acceptances.user_id,
  }));
}

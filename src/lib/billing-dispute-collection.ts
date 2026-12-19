import "server-only";
import type Stripe from "stripe";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import {
  getStripe,
  retrieveStripeSubscriptionIfExists,
  stripeSubscriptionTerminated,
} from "@/lib/billing-stripe";

/**
 * Encaissement d'un abonnement pendant la contestation d'un de ses paiements auprès de la banque
 * (`charge.dispute.*`, demande d'information comprise). À l'ouverture : prélèvements suspendus chez
 * Stripe et relances des factures déjà émises retenues. À la clôture en faveur du compte : suspension
 * levée, puis relances reprises sauf résiliation programmée. Ce qui n'a pas été prélevé pendant la
 * suspension n'est pas rattrapé (`behavior: "void"`).
 *
 * Chaque décision se prend sur l'état relu chez Stripe, jamais sur le contenu de l'événement. Les clés
 * d'idempotence dérivent de l'identifiant de l'événement Stripe : une relivraison garde la même clé,
 * un autre événement du même litige ne reçoit pas la réponse mémorisée d'un appel précédent. Toute
 * erreur de Stripe remonte : l'événement est rejoué.
 */

/** Métadonnée de l'abonnement Stripe : suspension posée pour un litige (valeur : son identifiant). */
export const DISPUTE_PAUSE_METADATA_KEY = "immojudis_dispute_pause";
/** Métadonnée d'une facture : relances retenues pour un litige (valeur : son identifiant). */
export const DISPUTE_HOLD_METADATA_KEY = "immojudis_dispute_hold";

/** Statuts d'un abonnement que Stripe peut encore prélever. */
const COLLECTING_STATUSES: ReadonlySet<Stripe.Subscription.Status> = new Set([
  "trialing",
  "active",
  "past_due",
  "unpaid",
]);

/** Factures qu'une relance ou une finalisation automatique peut encore faire prélever. */
const HOLDABLE_INVOICE_STATUSES = ["draft", "open"] as const;

/**
 * Identifiant du litige pour lequel l'encaissement est suspendu, `null` si l'encaissement n'est pas
 * suspendu ou si la suspension ne porte pas notre repère (posée à la main dans le tableau de bord).
 * Seule lecture du repère : synchronisation, reprise, rapprochement.
 */
export function disputePauseIdOf(
  subscription: Pick<Stripe.Subscription, "pause_collection" | "metadata">,
): string | null {
  if (!subscription.pause_collection) return null;
  return subscription.metadata?.[DISPUTE_PAUSE_METADATA_KEY] || null;
}

/**
 * Un paiement du compte est-il contesté auprès de la banque ? Lu en base (`stripe_payment_lifecycle`),
 * où le webhook écrit le litige avant tout appel à Stripe. Une erreur de lecture remonte.
 */
export async function userHasOpenPaymentDispute(userId: string): Promise<boolean> {
  const { data, error } = await supabaseAdmin
    .from("stripe_payment_lifecycle")
    .select("payment_intent_id")
    .eq("user_id", userId)
    .eq("state", "disputed")
    .limit(1);
  if (error) throw new Error(error.message || "Stripe dispute read failed.");
  return (data?.length ?? 0) > 0;
}

export type CollectionSuspension =
  | "suspended"
  | "already_suspended"
  | "paused_by_operator"
  | "not_collecting";

type SuspensionKeys = { pause: string; hold: (invoiceId: string) => string };

/**
 * Ouverture d'un litige : suspend les prélèvements de l'abonnement et retient les relances de ses
 * factures. Renvoie l'abonnement tel que Stripe le tient après coup (`null` s'il est introuvable).
 */
export function suspendCollectionForDispute(
  subscriptionId: string,
  disputeId: string,
  eventId: string,
): Promise<{ outcome: CollectionSuspension; subscription: Stripe.Subscription | null }> {
  return suspendCollection(subscriptionId, disputeId, {
    pause: `immojudis-dispute-pause-${eventId}`,
    hold: (invoiceId) => `immojudis-dispute-hold-${eventId}-${invoiceId}`,
  });
}

/**
 * La suspension d'abord, puis la retenue : si la retenue échoue, la relivraison trouve la suspension
 * posée et ne retente que la retenue.
 *
 * - Abonnement introuvable ou que Stripe ne prélève plus : rien n'est écrit (`not_collecting`).
 * - Sans suspension : suspension `void` (aucun rattrapage à la reprise), sans date de reprise, avec
 *   notre repère (`suspended`).
 * - Suspension avec notre repère (relivraison, second litige) : rien n'est réécrit
 *   (`already_suspended`).
 * - Suspension sans repère, posée à la main : laissée telle quelle (`paused_by_operator`).
 *
 * Dans les trois derniers cas, les factures ouvertes et les brouillons sont retenus : une suspension
 * n'arrête pas les relances d'une facture déjà émise, ni la finalisation d'un brouillon déjà créé
 * (comportement de Stripe supposé, à vérifier en mode test).
 */
async function suspendCollection(
  subscriptionId: string,
  disputeId: string,
  keys: SuspensionKeys,
): Promise<{ outcome: CollectionSuspension; subscription: Stripe.Subscription | null }> {
  const current = await retrieveStripeSubscriptionIfExists(subscriptionId);
  if (!current || !COLLECTING_STATUSES.has(current.status)) {
    return { outcome: "not_collecting", subscription: current };
  }
  let outcome: CollectionSuspension;
  let subscription = current;
  if (!current.pause_collection) {
    subscription = await getStripe().subscriptions.update(
      current.id,
      {
        pause_collection: { behavior: "void" },
        metadata: { [DISPUTE_PAUSE_METADATA_KEY]: disputeId },
      },
      { idempotencyKey: keys.pause },
    );
    outcome = "suspended";
  } else if (disputePauseIdOf(current)) {
    outcome = "already_suspended";
  } else {
    console.warn("[billing] collection paused by an operator: suspension left as is", {
      subscription: current.id,
      dispute: disputeId,
    });
    outcome = "paused_by_operator";
  }
  for (const invoice of await listHoldableInvoices(current.id)) {
    if (invoice.auto_advance === false) continue;
    await getStripe().invoices.update(
      invoice.id,
      { auto_advance: false, metadata: { [DISPUTE_HOLD_METADATA_KEY]: disputeId } },
      { idempotencyKey: keys.hold(invoice.id) },
    );
  }
  return { outcome, subscription };
}

export type CollectionResumption =
  | "resumed"
  | "nothing_to_resume"
  | "other_dispute_open"
  | "resuspended"
  | "paused_by_operator"
  | "not_collecting";

/**
 * Clôture d'un litige en faveur du compte (`current` vient d'être relu chez Stripe). Dans l'ordre :
 *
 * 1. Abonnement terminé : rien à reprendre (`not_collecting`).
 * 2. Un autre litige du compte est ouvert : rien n'est touché (`other_dispute_open`).
 * 3. Suspension avec notre repère (d'un litige quelconque) : levée par une mise à jour, jamais par
 *    `subscriptions.resume`, qui sert au statut `paused` et crée une facture.
 * 4. Suspension encore présente (posée à la main) : aucune facture relâchée, sinon son prélèvement
 *    tomberait pendant un accès suspendu (`paused_by_operator`).
 * 5. Relances reprises sur les factures que nous avons retenues, sauf résiliation programmée : la
 *    confirmation de résiliation a promis qu'aucun prélèvement n'aurait lieu d'ici la fin.
 * 6. Recontrôle : un litige ouvert entre-temps fait reposer la suspension et la retenue
 *    (`resuspended`). L'ouverture écrit son litige en base avant de lire Stripe : soit elle a lu après
 *    nos levées et pose elle-même la suspension, soit son écriture précède ce recontrôle.
 *
 * L'appelant synchronise ensuite l'abonnement renvoyé ; si un appel échoue, l'erreur remonte avant
 * la synchronisation et l'accès reste fermé jusqu'à la relivraison.
 */
export async function resumeCollectionAfterDispute(
  current: Stripe.Subscription,
  userId: string,
  disputeId: string,
  eventId: string,
): Promise<{ outcome: CollectionResumption; subscription: Stripe.Subscription }> {
  if (stripeSubscriptionTerminated(current.status)) {
    return { outcome: "not_collecting", subscription: current };
  }
  if (await userHasOpenPaymentDispute(userId)) {
    return { outcome: "other_dispute_open", subscription: current };
  }
  const lifted = disputePauseIdOf(current) !== null;
  const subscription = lifted
    ? await getStripe().subscriptions.update(
        current.id,
        { pause_collection: "", metadata: { [DISPUTE_PAUSE_METADATA_KEY]: "" } },
        { idempotencyKey: `immojudis-dispute-resume-${eventId}` },
      )
    : current;
  if (subscription.pause_collection) {
    return { outcome: "paused_by_operator", subscription };
  }
  if (!subscriptionEnding(subscription)) {
    await releaseDisputeHolds(subscription.id, eventId);
  }
  if (await userHasOpenPaymentDispute(userId)) {
    const again = await suspendCollection(subscription.id, disputeId, {
      pause: `immojudis-dispute-repause-${eventId}`,
      hold: (invoiceId) => `immojudis-dispute-rehold-${eventId}-${invoiceId}`,
    });
    return { outcome: "resuspended", subscription: again.subscription ?? subscription };
  }
  return { outcome: lifted ? "resumed" : "nothing_to_resume", subscription };
}

/**
 * Résiliation programmée, en fin de période (`cancel_at_period_end`) ou à une date (`cancel_at`) : le
 * client a résilié, les relances de ses factures retenues ne reprennent pas.
 */
function subscriptionEnding(
  subscription: Pick<Stripe.Subscription, "cancel_at_period_end" | "cancel_at">,
): boolean {
  return subscription.cancel_at_period_end || subscription.cancel_at != null;
}

/**
 * Relances reprises sur les factures retenues pour un litige : `auto_advance` remis et repère retiré.
 * Une facture retenue à la main (sans notre repère) n'est jamais touchée.
 */
async function releaseDisputeHolds(subscriptionId: string, eventId: string): Promise<void> {
  for (const invoice of await listHoldableInvoices(subscriptionId)) {
    if (invoice.auto_advance !== false || !invoice.metadata?.[DISPUTE_HOLD_METADATA_KEY]) continue;
    await getStripe().invoices.update(
      invoice.id,
      { auto_advance: true, metadata: { [DISPUTE_HOLD_METADATA_KEY]: "" } },
      { idempotencyKey: `immojudis-dispute-release-${eventId}-${invoice.id}` },
    );
  }
}

/**
 * Factures ouvertes et brouillons de l'abonnement. Une liste tronquée fait échouer l'événement, qui
 * sera rejoué : une facture non lue pourrait être prélevée pendant le litige.
 */
async function listHoldableInvoices(subscriptionId: string): Promise<Stripe.Invoice[]> {
  const invoices: Stripe.Invoice[] = [];
  for (const status of HOLDABLE_INVOICE_STATUSES) {
    const page = await getStripe().invoices.list({
      subscription: subscriptionId,
      status,
      limit: 100,
    });
    if (page.has_more) {
      throw new Error(`Stripe subscription ${subscriptionId}: ${status} invoices list truncated.`);
    }
    invoices.push(...page.data);
  }
  return invoices;
}

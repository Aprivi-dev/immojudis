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
 * Stripe, relances des factures déjà émises et finalisation des brouillons retenues. À la clôture en
 * faveur du compte : suspension levée, puis relances reprises sur les factures ouvertes, sauf
 * résiliation programmée. Ce qui n'a pas été prélevé pendant la suspension n'est pas rattrapé
 * (`behavior: "void"`) : seul un mois déjà impayé avant le litige (facture ouverte) est de nouveau
 * relancé. Un brouillon retenu à l'ouverture correspond à une période passée en suspension : il
 * reste retenu, jamais prélevé.
 *
 * Chaque décision se prend sur l'état relu chez Stripe, jamais sur le contenu de l'événement. Toute
 * erreur de Stripe remonte : l'événement est rejoué. Les écritures n'ont pas de clé d'idempotence :
 * chacune fixe un état, la rejouer donne le même résultat. Une clé n'y protégerait de rien, et Stripe
 * resservirait pendant 24 heures la réponse mémorisée d'un premier appel, erreur comprise, à chaque
 * relivraison : la suspension serait retardée d'autant, ou un changement fait à la main entre-temps
 * ne serait pas corrigé.
 */

/** Métadonnée de l'abonnement Stripe : suspension posée pour un litige (valeur : son identifiant). */
const DISPUTE_PAUSE_METADATA_KEY = "immojudis_dispute_pause";
/** Métadonnée d'une facture : relances retenues pour un litige (valeur : son identifiant). */
const DISPUTE_HOLD_METADATA_KEY = "immojudis_dispute_hold";

/** Statuts d'un abonnement que Stripe peut encore prélever. */
const COLLECTING_STATUSES: ReadonlySet<Stripe.Subscription.Status> = new Set([
  "trialing",
  "active",
  "past_due",
  "unpaid",
]);

/**
 * Factures retenues à l'ouverture : celles qu'une finalisation ou une relance automatique peut encore
 * faire prélever. Les brouillons sont lus d'abord : un brouillon finalisé entre les deux lectures est
 * vu parmi les factures ouvertes.
 */
const HOLDABLE_INVOICE_STATUSES = ["draft", "open"] as const;
/** Factures relâchées à la reprise : un mois déjà impayé avant le litige, jamais un brouillon. */
const RELEASABLE_INVOICE_STATUSES = ["open"] as const;

/**
 * Identifiant du litige pour lequel l'encaissement est suspendu, `null` si l'encaissement n'est pas
 * suspendu ou si la suspension ne porte pas notre repère (posée à la main dans le tableau de bord).
 * Seule lecture du repère : synchronisation, suspension, reprise, rapprochement.
 */
export function disputePauseIdOf(
  subscription: Pick<Stripe.Subscription, "pause_collection" | "metadata">,
): string | null {
  if (!subscription.pause_collection) return null;
  return subscription.metadata?.[DISPUTE_PAUSE_METADATA_KEY] || null;
}

/**
 * L'état d'un paiement concerne-t-il cet abonnement ? Il ne vaut que pour l'abonnement que la charge a
 * payé ; sans abonnement connu en base, il vaut pour tout le compte. Même règle que
 * `public.apply_stripe_subscription_state`.
 */
export function paymentConcernsSubscription(
  payment: { stripe_subscription_id: string | null },
  subscriptionId: string | null,
): boolean {
  return (
    payment.stripe_subscription_id == null || payment.stripe_subscription_id === subscriptionId
  );
}

/**
 * Paiements du compte contestés auprès de la banque. Lus en base (`stripe_payment_lifecycle`), où le
 * webhook écrit le litige avant toute écriture chez Stripe. Une erreur de lecture remonte.
 */
async function openPaymentDisputes(userId: string) {
  const { data, error } = await supabaseAdmin
    .from("stripe_payment_lifecycle")
    .select("stripe_subscription_id")
    .eq("user_id", userId)
    .eq("state", "disputed");
  if (error) throw new Error(error.message || "Stripe dispute read failed.");
  return data ?? [];
}

/** Un paiement du compte est-il contesté, quel que soit l'abonnement qu'il a payé ? */
export async function userHasOpenPaymentDispute(userId: string): Promise<boolean> {
  return (await openPaymentDisputes(userId)).length > 0;
}

/** Un paiement de cet abonnement du compte est-il contesté ? */
export async function subscriptionHasOpenPaymentDispute(
  userId: string,
  subscriptionId: string,
): Promise<boolean> {
  return (await openPaymentDisputes(userId)).some((payment) =>
    paymentConcernsSubscription(payment, subscriptionId),
  );
}

type CollectionSuspension =
  | "suspended"
  | "already_suspended"
  | "paused_by_operator"
  | "not_collecting";

/**
 * Litige ouvert : suspend les prélèvements de l'abonnement et retient ses factures. Renvoie
 * l'abonnement tel que Stripe le tient après coup (`null` s'il est introuvable). La suspension
 * d'abord, puis la retenue : si la retenue échoue, la relivraison trouve la suspension posée et ne
 * refait que la retenue. Ne réécrit rien de ce qui est déjà en place.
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
 * (comportement de Stripe supposé, à vérifier en mode test). Une facture déjà retenue n'est pas
 * réécrite.
 */
export async function suspendCollectionForDispute(
  subscriptionId: string,
  disputeId: string,
): Promise<{ outcome: CollectionSuspension; subscription: Stripe.Subscription | null }> {
  const current = await retrieveStripeSubscriptionIfExists(subscriptionId);
  if (!current || !COLLECTING_STATUSES.has(current.status)) {
    return { outcome: "not_collecting", subscription: current };
  }
  let outcome: CollectionSuspension;
  let subscription = current;
  if (!current.pause_collection) {
    subscription = await getStripe().subscriptions.update(current.id, {
      pause_collection: { behavior: "void" },
      metadata: { [DISPUTE_PAUSE_METADATA_KEY]: disputeId },
    });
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
  for (const invoice of await listInvoices(current.id, HOLDABLE_INVOICE_STATUSES)) {
    if (invoice.auto_advance === false) continue;
    await getStripe().invoices.update(invoice.id, {
      auto_advance: false,
      metadata: { [DISPUTE_HOLD_METADATA_KEY]: disputeId },
    });
  }
  return { outcome, subscription };
}

type CollectionResumption =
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
 * 2. Un autre litige de l'abonnement est ouvert : la suspension et la retenue sont garanties, comme à
 *    l'ouverture (`other_dispute_open`). Une livraison précédente de cet événement a pu lever la
 *    suspension puis échouer avant le recontrôle (6), pendant que l'autre litige s'ouvrait.
 * 3. Suspension avec notre repère (d'un litige quelconque) : levée par une mise à jour, jamais par
 *    `subscriptions.resume`, qui sert au statut `paused` et crée une facture.
 * 4. Suspension encore présente (posée à la main) : aucune facture relâchée, sinon son prélèvement
 *    tomberait pendant un accès suspendu (`paused_by_operator`).
 * 5. Relances reprises sur les factures ouvertes que nous avons retenues, sauf résiliation
 *    programmée : la confirmation de résiliation a promis qu'aucun prélèvement n'aurait lieu d'ici la
 *    fin.
 * 6. Recontrôle : un litige ouvert entre-temps fait reposer la suspension et la retenue
 *    (`resuspended`). L'ouverture écrit son litige en base avant de lire Stripe : soit elle a lu après
 *    nos levées et pose elle-même la suspension, soit son écriture précède ce recontrôle.
 *
 * Le repère d'une suspension reposée en 2 ou 6 porte le litige clos : la base ne dit pas lequel est
 * ouvert, et la reprise lève notre suspension quel que soit le litige de son repère.
 *
 * L'appelant synchronise ensuite l'abonnement renvoyé si la ligne du compte le porte ; si un appel
 * échoue, l'erreur remonte avant la synchronisation et l'accès reste fermé jusqu'à la relivraison.
 */
export async function resumeCollectionAfterDispute(
  current: Stripe.Subscription,
  userId: string,
  disputeId: string,
): Promise<{ outcome: CollectionResumption; subscription: Stripe.Subscription }> {
  if (stripeSubscriptionTerminated(current.status)) {
    return { outcome: "not_collecting", subscription: current };
  }
  if (await subscriptionHasOpenPaymentDispute(userId, current.id)) {
    const kept = await suspendCollectionForDispute(current.id, disputeId);
    return { outcome: "other_dispute_open", subscription: kept.subscription ?? current };
  }
  const lifted = disputePauseIdOf(current) !== null;
  const subscription = lifted
    ? await getStripe().subscriptions.update(current.id, {
        pause_collection: "",
        metadata: { [DISPUTE_PAUSE_METADATA_KEY]: "" },
      })
    : current;
  if (subscription.pause_collection) {
    return { outcome: "paused_by_operator", subscription };
  }
  if (disputeHoldsReleasable(subscription)) {
    await releaseDisputeHolds(subscription.id);
  }
  if (await subscriptionHasOpenPaymentDispute(userId, subscription.id)) {
    const again = await suspendCollectionForDispute(subscription.id, disputeId);
    return { outcome: "resuspended", subscription: again.subscription ?? subscription };
  }
  return { outcome: lifted ? "resumed" : "nothing_to_resume", subscription };
}

/**
 * La reprise relâcherait-elle les factures retenues de cet abonnement ? Seulement s'il n'est pas
 * terminé, que ses prélèvements ne sont plus suspendus (une suspension restée en place, posée à la
 * main, garderait l'accès coupé pendant le prélèvement), et sans résiliation programmée, en fin de
 * période (`cancel_at_period_end`) ou à une date (`cancel_at`) : la confirmation de résiliation a
 * promis qu'aucun prélèvement n'aurait lieu d'ici la fin. Le rapprochement lit la même règle pour
 * dire si une facture retenue aurait dû être relâchée.
 */
export function disputeHoldsReleasable(
  subscription: Pick<
    Stripe.Subscription,
    "status" | "pause_collection" | "cancel_at_period_end" | "cancel_at"
  >,
): boolean {
  return (
    !stripeSubscriptionTerminated(subscription.status) &&
    !subscription.pause_collection &&
    !subscription.cancel_at_period_end &&
    subscription.cancel_at == null
  );
}

/**
 * Facture que la reprise relâche : ouverte (un mois impayé avant le litige), relances arrêtées et
 * notre repère posé. Un brouillon retenu reste retenu ; une facture retenue à la main (sans notre
 * repère) n'est jamais touchée. Seule lecture du repère d'une facture : reprise et rapprochement.
 */
export function releasableDisputeHold(
  invoice: Pick<Stripe.Invoice, "status" | "auto_advance" | "metadata">,
): boolean {
  return (
    RELEASABLE_INVOICE_STATUSES.some((status) => status === invoice.status) &&
    invoice.auto_advance === false &&
    Boolean(invoice.metadata?.[DISPUTE_HOLD_METADATA_KEY])
  );
}

/** Relances reprises sur les factures retenues pour un litige : `auto_advance` remis et repère retiré. */
async function releaseDisputeHolds(subscriptionId: string): Promise<void> {
  for (const invoice of await listInvoices(subscriptionId, RELEASABLE_INVOICE_STATUSES)) {
    if (!releasableDisputeHold(invoice)) continue;
    await getStripe().invoices.update(invoice.id, {
      auto_advance: true,
      metadata: { [DISPUTE_HOLD_METADATA_KEY]: "" },
    });
  }
}

/**
 * Factures de l'abonnement dans ces statuts. Une liste tronquée fait échouer l'événement, qui sera
 * rejoué : une facture non lue pourrait être prélevée pendant le litige.
 */
async function listInvoices(
  subscriptionId: string,
  statuses: readonly Stripe.InvoiceListParams.Status[],
): Promise<Stripe.Invoice[]> {
  const invoices: Stripe.Invoice[] = [];
  for (const status of statuses) {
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

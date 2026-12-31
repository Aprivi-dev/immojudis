import "server-only";
import Stripe from "stripe";
import type { SupabaseAuthContext } from "@/integrations/supabase/auth-middleware";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import type { Database } from "@/integrations/supabase/types";
import { VAT_EXEMPTION_INVOICE_MENTION } from "@/lib/analysis-offer";
import { ConfigurationError } from "@/lib/api-errors";
import { serverEnv } from "@/lib/env";
import { asRecordOrNull, numberValue, stringValue } from "@/lib/guards";
import { resolveSiteOrigin } from "@/lib/site-url";
import { isUuid } from "@/lib/uuid";

/**
 * Socle Stripe partagé par les modules de facturation : client Stripe, client Stripe du compte,
 * lectures communes. Ne dépend d'aucun d'eux : chacun peut l'importer sans créer de cycle.
 */

export type BillingSessionResponse = {
  url: string;
};

export type UserSubscriptionRow = Database["public"]["Tables"]["user_subscriptions"]["Row"];

const STRIPE_API_VERSION = "2026-06-24.dahlia";

let stripeClient: Stripe | undefined;

export function stripeSecretKey(): string {
  const key = serverEnv().stripe.secretKey;
  if (!key) throw new ConfigurationError("Stripe n'est pas configuré: STRIPE_SECRET_KEY manquant.");
  return key;
}

export function getStripe(): Stripe {
  if (!stripeClient) {
    stripeClient = new Stripe(stripeSecretKey(), {
      apiVersion: STRIPE_API_VERSION,
      maxNetworkRetries: 2,
      typescript: true,
    });
  }

  return stripeClient;
}

export function resolveBillingOrigin(requestOrigin?: string | null): string {
  return resolveSiteOrigin(process.env, requestOrigin || "http://localhost:3000")!;
}

export function stripeCustomerIdempotencyKey(userId: string): string {
  const normalizedUserId = userId.trim();
  if (!normalizedUserId) throw new Error("Stripe customer: user id is missing.");
  return `immojudis-customer-${normalizedUserId}`;
}

/**
 * Client Stripe du compte : le retrouve chez Stripe par sa métadonnée `user_id`, sinon le crée.
 * Seule règle des deux parcours (abonnement et achat à l'unité) : la base ne garde l'identifiant du
 * client que pour l'abonnement, et la clé d'idempotence de la création ne vaut que 24 heures chez
 * Stripe. Sans cette recherche, deux achats à plus de 24 heures d'intervalle créeraient deux clients.
 * Une erreur de la recherche remonte : créer quand même referait des doublons.
 */
export async function findOrCreateStripeCustomer(
  stripe: Stripe,
  auth: SupabaseAuthContext,
): Promise<Stripe.Customer> {
  const oldest = (await findStripeCustomersOfAccount(stripe, auth.userId)).reduce<
    Stripe.Customer | undefined
  >((kept, customer) => (!kept || customer.created < kept.created ? customer : kept), undefined);
  if (oldest) return oldest;

  // La recherche Stripe n'indexe un nouveau client qu'après un délai : deux créations rapprochées ne
  // se voient pas. La clé d'idempotence couvre ce délai (24 heures) en rendant le même client, à
  // condition de garder les mêmes paramètres pour les deux parcours (sinon Stripe refuse la seconde).
  return stripe.customers.create(
    {
      email: typeof auth.claims.email === "string" ? auth.claims.email : undefined,
      // Franchise en base de TVA : mention obligatoire sur chaque facture émise par Stripe.
      invoice_settings: { footer: VAT_EXEMPTION_INVOICE_MENTION },
      metadata: {
        user_id: auth.userId,
        source: "immojudis",
      },
    },
    {
      idempotencyKey: stripeCustomerIdempotencyKey(auth.userId),
    },
  );
}

/**
 * Clients Stripe (non supprimés) rattachés au compte par leur métadonnée `user_id` : seule requête qui
 * les retrouve, pour la création (`findOrCreateStripeCustomer`) comme pour l'effacement du compte.
 */
export async function findStripeCustomersOfAccount(
  stripe: Stripe,
  userId: string,
): Promise<Stripe.Customer[]> {
  // Le jeton vérifié donne un UUID ; on le contrôle quand même avant de l'écrire dans la requête de
  // recherche, pour qu'aucune valeur ne puisse en changer la syntaxe.
  if (!isUuid(userId)) throw new Error("Stripe customer: user id is not a UUID.");
  const found = await stripe.customers.search({
    query: `metadata['user_id']:'${userId}'`,
    limit: 100,
  });
  return found.data.filter((customer) => !customer.deleted);
}

/**
 * Compte rattaché à un client Stripe, par la ligne d'abonnement qui garde l'identifiant du client ;
 * `null` sans client, ou si aucune ligne ne le porte. Une erreur de lecture remonte.
 */
export async function userIdOfStripeCustomer(
  customer: string | Stripe.Customer | Stripe.DeletedCustomer | null,
): Promise<string | null> {
  const customerId = stripeObjectId(customer);
  if (!customerId) return null;
  const { data, error } = await supabaseAdmin
    .from("user_subscriptions")
    .select("user_id")
    .eq("stripe_customer_id", customerId)
    .maybeSingle();
  if (error) throw error;
  return data?.user_id ?? null;
}

export async function getUserSubscription(
  auth: SupabaseAuthContext,
): Promise<UserSubscriptionRow | null> {
  const { data, error } = await auth.supabase
    .from("user_subscriptions")
    .select("*")
    .eq("user_id", auth.userId)
    .maybeSingle();

  if (error) throw error;
  return data;
}

/**
 * Stripe a-t-il répondu que l'objet demandé n'existe pas ? Seul le code `resource_missing` le dit :
 * le texte d'un refus n'est pas un contrat. Le SDK n'a aucun code pour « abonnement déjà résilié » :
 * le reconnaître demande de relire l'abonnement.
 */
export function isStripeResourceMissing(error: unknown): boolean {
  return (error as { code?: unknown } | null)?.code === "resource_missing";
}

/**
 * Champs d'une erreur Stripe qui disent sa cause sans recopier le message : type, statut HTTP, code
 * (`name` vaut toujours « Error »).
 */
export function stripeErrorFields(error: unknown) {
  const record = asRecordOrNull(error);
  return {
    type: stringValue(record?.type),
    statusCode: numberValue(record?.statusCode),
    code: stringValue(record?.code),
  };
}

/**
 * L'abonnement tel que Stripe le tient maintenant ; `null` si Stripe ne le connaît pas (ou plus).
 * Toute autre erreur remonte.
 */
export async function retrieveStripeSubscriptionIfExists(
  ...args: [subscriptionId: string, params?: Stripe.SubscriptionRetrieveParams]
): Promise<Stripe.Subscription | null> {
  try {
    return await getStripe().subscriptions.retrieve(...args);
  } catch (error) {
    if (isStripeResourceMissing(error)) return null;
    throw error;
  }
}

/** Tous les abonnements d'un client Stripe, terminés compris ; `expand` : champs à développer. */
export async function listCustomerSubscriptions(
  stripe: Stripe,
  customerId: string,
  expand?: string[],
): Promise<Stripe.Subscription[]> {
  const data: Stripe.Subscription[] = [];
  let startingAfter: string | undefined;
  let hasMore = true;

  while (hasMore) {
    const page = await stripe.subscriptions.list({
      customer: customerId,
      status: "all",
      limit: 100,
      ...(expand ? { expand } : {}),
      ...(startingAfter ? { starting_after: startingAfter } : {}),
    });
    data.push(...page.data);
    hasMore = page.has_more;
    startingAfter = page.data.at(-1)?.id;
    if (!startingAfter) hasMore = false;
  }

  return data;
}

/**
 * L'abonnement Stripe est-il terminé ? `canceled` (résilié) et `incomplete_expired` (premier
 * paiement jamais confirmé) sont les deux statuts dont Stripe ne sort plus : rien n'y est à résilier.
 */
export function stripeSubscriptionTerminated(status: Stripe.Subscription.Status): boolean {
  return status === "canceled" || status === "incomplete_expired";
}

/**
 * La charge est-elle remboursée en entier ? `amount_refunded` cumule chez Stripe les remboursements
 * successifs de la charge. Vaut pour l'abonnement comme pour l'achat à l'unité.
 */
export function stripeChargeFullyRefunded(
  amount: number | null | undefined,
  amountRefunded: number | null | undefined,
): boolean {
  return Boolean(amount && amount > 0 && amountRefunded != null && amountRefunded >= amount);
}

/**
 * Un litige clos en faveur du commerçant, ou qui n'a jamais abouti : `won`, mais aussi
 * `warning_closed` (demande d'information close sans contestation) et `prevented` (litige évité).
 * L'accès est rendu ; `lost` l'enlève, tout autre statut (ouvert, en examen) le suspend.
 */
export function stripeDisputeIsCleared(status: Stripe.Dispute.Status | string): boolean {
  return status === "won" || status === "warning_closed" || status === "prevented";
}

/**
 * Statuts connus d'un litige ouvert ou en examen. `stripeDisputeStatusToPaymentState` tient aussi un
 * statut inconnu pour un litige ouvert (le webhook coupe l'accès dans le doute) ; le rapprochement ne
 * confirme un litige ouvert que sur un statut connu. Un test relie les deux.
 */
export const KNOWN_OPEN_DISPUTE_STATUSES: ReadonlySet<string> = new Set<Stripe.Dispute.Status>([
  "needs_response",
  "under_review",
  "warning_needs_response",
  "warning_under_review",
]);

/** État d'un paiement d'après son litige : ouvert, perdu, ou clos sans perte. */
export type StripeDisputePaymentState = "disputed" | "dispute_lost" | "cleared";

export function stripeDisputeStatusToPaymentState(
  status: Stripe.Dispute.Status | string,
): StripeDisputePaymentState {
  if (stripeDisputeIsCleared(status)) return "cleared";
  if (status === "lost") return "dispute_lost";
  return "disputed";
}

/** États des litiges d'un paiement ; aucune lecture s'il n'a jamais été contesté. */
export async function disputeStatesOf(
  stripe: Stripe,
  charge: Pick<Stripe.Charge, "id" | "disputed">,
): Promise<StripeDisputePaymentState[]> {
  if (!charge.disputed) return [];
  const { data } = await stripe.disputes.list({ charge: charge.id, limit: 100 });
  return data.map(({ status }) => stripeDisputeStatusToPaymentState(status));
}

/** État d'un paiement : payé, remboursé en totalité, contesté, ou perdu en litige. */
export type StripePaymentState = "refunded" | "disputed" | "dispute_lost" | "paid";

/**
 * Relecture d'un paiement avant d'en faire dépendre un accès ou un email : 5 secondes par tentative, un
 * seul nouvel essai. Ce n'est pas une borne stricte : environ 10,5 s si Stripe ne répond pas, et l'attente
 * demandée par `Retry-After` (60 s au plus) sur un 503. Ensuite l'erreur remonte.
 */
export const PAYMENT_READ_OPTIONS: Stripe.RequestOptions = { timeout: 5_000, maxNetworkRetries: 1 };

/** État d'un paiement d'après son litige : ouvert (demande d'information comprise), perdu ou clos. */
export function paymentStateOfDispute(
  status: Stripe.Dispute.Status,
): Exclude<StripePaymentState, "refunded"> {
  const state = stripeDisputeStatusToPaymentState(status);
  return state === "cleared" ? "paid" : state;
}

/**
 * État du paiement d'après Stripe maintenant : la session d'un événement traité plus tard date du paiement
 * et ne le dit pas. Les litiges ne sont lus que si la charge en a eu un.
 */
export async function readStripePaymentState(paymentIntentId: string): Promise<StripePaymentState> {
  const { latest_charge: charge } = await getStripe().paymentIntents.retrieve(
    paymentIntentId,
    { expand: ["latest_charge"] },
    PAYMENT_READ_OPTIONS,
  );
  if (!charge || typeof charge === "string") {
    throw new Error(`Stripe payment ${paymentIntentId}: charge not expanded.`);
  }
  if (stripeChargeFullyRefunded(charge.amount, charge.amount_refunded)) return "refunded";
  return charge.disputed ? readDisputedPaymentState(paymentIntentId) : "paid";
}

/**
 * État d'un paiement contesté, d'après tous ses litiges : un seul perdu l'emporte, puis un seul ouvert.
 * `announced`, le litige d'un événement, ne compte que si la liste de Stripe ne le porte pas encore.
 */
export async function readDisputedPaymentState(
  paymentIntentId: string,
  announced?: Pick<Stripe.Dispute, "id" | "status">,
): Promise<Exclude<StripePaymentState, "refunded">> {
  const { data: disputes } = await getStripe().disputes.list(
    { payment_intent: paymentIntentId, limit: 100 },
    PAYMENT_READ_OPTIONS,
  );
  if (disputes.length === 0) {
    // Un code, comme les erreurs de Stripe : les journaux ne gardent pas le message (`stripeErrorFields`).
    throw Object.assign(
      new Error(`Stripe payment ${paymentIntentId}: disputed charge without dispute.`),
      { code: "dispute_not_found" },
    );
  }
  const known =
    announced && !disputes.some(({ id }) => id === announced.id)
      ? [...disputes, announced]
      : disputes;
  const states = new Set(known.map((dispute) => paymentStateOfDispute(dispute.status)));
  if (states.has("dispute_lost")) return "dispute_lost";
  return states.has("disputed") ? "disputed" : "paid";
}

export function stripeObjectId(value: unknown): string | null {
  if (!value) return null;
  if (typeof value === "string") return value;
  if (typeof value === "object" && "id" in value && typeof value.id === "string") {
    return value.id;
  }
  return null;
}

/**
 * Le paiement d'une facture désigne-t-il cette charge ? Avec `STRIPE_API_VERSION`, une facture ne
 * porte plus sa charge : son paiement (`Invoice.payments`) désigne le PaymentIntent de la charge, ou
 * la charge elle-même quand elle n'a pas de PaymentIntent.
 */
export function invoicePaymentDesignatesCharge(
  payment: Stripe.InvoicePayment.Payment,
  charge: Pick<Stripe.Charge, "id" | "payment_intent">,
): boolean {
  const chargeId = stripeObjectId(payment.charge);
  const paymentIntentId = stripeObjectId(payment.payment_intent);
  return (
    chargeId === charge.id ||
    (paymentIntentId !== null && paymentIntentId === stripeObjectId(charge.payment_intent))
  );
}

/**
 * Le paiement d'une facture a-t-il été réglé ? `status` vaut `paid`, ou, à défaut, la date de
 * règlement est renseignée : rien dans le contrat de Stripe ne garantit que `status` reste `paid`
 * après un remboursement, alors que `paid_at` date un règlement qui a eu lieu. Une date `null` ou
 * absente ne vaut pas règlement. L'objet `status_transitions`, que le SDK déclare toujours présent,
 * manquant : la lecture est incomplète, l'erreur fait rejouer l'événement.
 */
export function invoicePaymentSettled(
  payment: Pick<Stripe.InvoicePayment, "status" | "status_transitions">,
): boolean {
  return payment.status === "paid" || payment.status_transitions.paid_at != null;
}

import "server-only";
import { assertAdmin } from "@/lib/admin-auth.server";
import type Stripe from "stripe";
import { z } from "zod";
import type { SupabaseAuthContext } from "@/integrations/supabase/auth-middleware";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { ANALYSIS_CHECKOUT_EXPIRY_MINUTES } from "@/lib/analysis-offer";
import { PublicApiError } from "@/lib/api-errors";
import { getStripe } from "@/lib/billing";
import {
  disputeStatesOf,
  invoicePaymentDesignatesCharge,
  invoicePaymentSettled,
} from "@/lib/billing-stripe";
import { withdrawalWaiverAcknowledged } from "@/lib/commercial-acceptance";
import { formatPriceWithCents } from "@/lib/format/numbers";
import { withOperatorNote } from "@/lib/privacy-operator-notes";
import {
  withdrawalConclusionOf,
  withdrawalPurchaseIdOf,
  withdrawalTargetOf,
} from "@/lib/privacy-request-types";
import {
  updatePrivacyRequestForAdmin,
  type PrivacyRequestAdminSummary,
} from "@/lib/privacy-requests";
import {
  hasLiveDeductionReservation,
  hasPurchaseDeductedFrom,
  isDeductedPurchase,
  purchasesWithAccessProvided,
  readAnalysisSubscriptionContract,
} from "@/lib/withdrawable-contracts";
import {
  sentAfterLastDay,
  withdrawalLastDay,
  withdrawalTiming,
  type WithdrawalTiming,
} from "@/lib/withdrawal-period";

/*
 * Règle métier de la rétractation (CGU, version 2026-12-04.1, articles 2 bis et 6) :
 * - le consommateur dispose de 14 jours à compter de la conclusion du contrat (pour un achat à l'unité :
 *   du paiement) pour se rétracter (art. L. 221-18) ; le remboursement est dû au plus tard 14 jours après
 *   la notification (art. L. 221-24 : échéance `due_at` de la demande) ;
 * - abonnement Analyse : l'exécution immédiate demandée laisse dû un montant proportionné au service déjà
 *   fourni (mode `prorata`), arrêté à la date d'ENVOI de la demande : la date de traitement ne réduit
 *   jamais le remboursement ; le droit n'est perdu qu'en cas d'exécution complète ;
 * - achat à l'unité déduit du premier mois : le client récupère ce qu'il a réellement payé pour
 *   l'abonnement, et la vente achetée reste ouverte. Le panneau propose alors le mode `full` ;
 * - achat d'une vente à l'unité : « l'analyse de la vente est fournie dès la confirmation du paiement, à la
 *   demande expresse du client, qui reconnaît avant le paiement perdre son droit de rétractation une fois
 *   l'accès fourni » (art. 6). Ce code n'en tire AUCUN refus automatique : savoir si l'accès a été fourni
 *   (vente débloquée, crédit utilisé ou non) et si la renonciation est valable (confirmation sur support
 *   durable, art. L. 221-28 13°) relève de l'opérateur. Le panneau lui montre ces faits
 *   (`getContractWithdrawalContext`), il décide : exécuter (remboursement intégral de l'achat) ou refuser
 *   la demande avec ses motifs.
 */

export const contractWithdrawalInputSchema = z.object({
  requestId: z.string().guid(),
  /**
   * `prorata`: the customer asked for immediate performance, so the part of
   * the period already provided stays due (art. L221-25 du Code de la
   * consommation). `full`: refund everything (goodwill, or no use of the service).
   * Ignored for a sale unlock purchase: its payment is refunded in full.
   */
  refundMode: z.enum(["prorata", "full"]),
  /**
   * The operator confirmed on the compliance screen: the subscription is cancelled and the
   * refund issued at once (same principle as `confirmEmail` for an erasure).
   */
  confirm: z.literal(true),
  /**
   * Rétractation envoyée après le dernier jour du délai (`sentAfterLastDay`) : l'opérateur a coché la
   * confirmation de plus. Exigée par `executeContractWithdrawal` dans ce cas seulement.
   */
  confirmLateWithdrawal: z.literal(true).optional(),
});

export type ContractWithdrawalInput = z.infer<typeof contractWithdrawalInputSchema>;

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Amount to give back, in cents, for one paid period.
 * Nothing is refundable before a charge exists, and the result never exceeds
 * what remains of the charge. What was already refunded on the charge counts
 * toward the amount due: a withdrawal run twice tops up to the
 * prorata at most, it never pays the prorata a second time.
 */
export function computeWithdrawalRefundCents({
  chargedCents,
  alreadyRefundedCents = 0,
  periodStart,
  periodEnd,
  submittedAt,
  mode,
}: {
  chargedCents: number;
  alreadyRefundedCents?: number;
  periodStart: Date;
  periodEnd: Date;
  /** Envoi de la demande : le service fourni après elle n'est jamais dû. */
  submittedAt: Date;
  mode: "prorata" | "full";
}): number {
  const alreadyRefunded = Math.max(0, alreadyRefundedCents);
  const refundable = Math.max(0, chargedCents - alreadyRefunded);
  if (refundable === 0) return 0;
  if (mode === "full") return refundable;

  const periodMs = periodEnd.getTime() - periodStart.getTime();
  if (!(periodMs > 0)) return 0;
  const elapsedMs = Math.min(Math.max(submittedAt.getTime() - periodStart.getTime(), 0), periodMs);
  // Round the provided part up to the next day: a started day is a day provided.
  const providedDays = Math.ceil(elapsedMs / DAY_MS);
  const periodDays = Math.ceil(periodMs / DAY_MS);
  const remainingShare = Math.max(0, (periodDays - providedDays) / periodDays);
  const dueCents = Math.floor(chargedCents * remainingShare);
  return Math.min(refundable, Math.max(0, dueCents - alreadyRefunded));
}

/** Metadata key that ties a Stripe refund to the withdrawal request that issued it. */
const WITHDRAWAL_REQUEST_METADATA_KEY = "withdrawal_request_id";

/**
 * Paiements du client lus en une page. Au-delà, la recherche d'un remboursement déjà émis ne
 * couvrirait plus tous ses paiements : la rétractation est refusée plutôt que de risquer un second
 * remboursement (plus de huit ans de mensualités : à traiter dans Stripe).
 */
const CUSTOMER_CHARGES_LIMIT = 100;

/**
 * La charge payée de la dernière facture de l'abonnement (lue avec ses `payments`), parmi les
 * charges du client : celle que désigne son paiement réglé (`invoicePaymentSettled`,
 * `invoicePaymentDesignatesCharge`).
 * `null` quand cette facture n'a rien encaissé (essai, premier mois à 0 €, facture impayée). Une facture qui a encaissé
 * sans charge retrouvée lève une erreur : la demande ne doit pas être close sans remboursement.
 */
function latestInvoiceCharge(
  subscription: Stripe.Subscription,
  charges: readonly Stripe.Charge[],
): Stripe.Charge | null {
  const invoice = subscription.latest_invoice;
  if (!invoice) return null;
  if (typeof invoice === "string") {
    throw new PublicApiError(
      "Dernière facture de l'abonnement illisible : rétractation à reprendre.",
      409,
    );
  }
  const payment = invoice.payments?.data.find(invoicePaymentSettled)?.payment;
  const charge =
    (payment &&
      charges.find(
        (candidate) => candidate.paid && invoicePaymentDesignatesCharge(payment, candidate),
      )) ??
    null;
  if (!charge && invoice.amount_paid > 0) {
    throw new PublicApiError(
      `Paiement de la facture ${invoice.id} introuvable parmi ceux du client : vérifier dans Stripe avant de relancer.`,
      409,
    );
  }
  return charge;
}

/** Le remboursement déjà émis pour cette demande, sur n'importe quelle charge du client. */
function findWithdrawalRefund(
  charges: readonly Stripe.Charge[],
  requestId: string,
): Stripe.Refund | undefined {
  for (const charge of charges) {
    const refund = charge.refunds?.data.find(
      (candidate) =>
        candidate.status !== "failed" &&
        candidate.status !== "canceled" &&
        candidate.metadata?.[WITHDRAWAL_REQUEST_METADATA_KEY] === requestId,
    );
    if (refund) return refund;
  }
  return undefined;
}

export type ContractWithdrawalResult = {
  request: PrivacyRequestAdminSummary;
  subscriptionCancelled: boolean;
  refundedCents: number;
};

/**
 * Handle a `contract_withdrawal` request end to end: cancel the Stripe
 * subscription now, refund the right amount, end the local entitlement and
 * close the request with an auditable note.
 */
export async function executeContractWithdrawal({
  auth,
  input,
  now = new Date(),
}: {
  auth: SupabaseAuthContext;
  input: ContractWithdrawalInput;
  now?: Date;
}): Promise<ContractWithdrawalResult> {
  assertAdmin(auth);
  // Defence in depth: the route already validates `confirm: true`; a caller that bypasses it
  // cancels and refunds nothing without the operator's confirmation.
  if ((input.confirm as unknown) !== true) {
    throw new PublicApiError("Confirmez la rétractation avant de l'exécuter.", 400);
  }

  const { data: request, error: requestError } = await supabaseAdmin
    .from("data_subject_requests")
    .select("id,request_type,status,user_id,identity_status,operator_notes,metadata,submitted_at")
    .eq("id", input.requestId)
    .single();
  if (requestError) throw requestError;
  if (request.request_type !== "contract_withdrawal") {
    throw new PublicApiError("Cette demande n'est pas une rétractation.", 409);
  }
  if (request.status === "completed" || request.status === "rejected") {
    throw new PublicApiError("Cette demande est déjà clôturée.", 409);
  }
  if (!request.user_id) {
    throw new PublicApiError("La demande n'est rattachée à aucun compte.", 409);
  }

  const purchaseId = withdrawalPurchaseIdOf(request.metadata);
  if (purchaseId) {
    const refund = await refundSaleUnlockPurchase({
      request: { id: request.id, userId: request.user_id, submittedAt: request.submitted_at },
      purchaseId,
      lateConfirmed: input.confirmLateWithdrawal === true,
      now,
    });
    const updated = await closeWithdrawal({
      auth,
      request,
      note: [
        `Rétractation de l'achat à l'unité ${purchaseId} exécutée le ${now.toISOString()}.`,
        refund.note,
      ],
      refundedCents: refund.refundedCents,
    });
    return { request: updated, subscriptionCancelled: false, refundedCents: refund.refundedCents };
  }

  assertLateWithdrawalConfirmed(
    withdrawalConclusionOf(withdrawalTargetOf(request.metadata)),
    request.submitted_at,
    input.confirmLateWithdrawal === true,
  );
  const { data: subscription, error: subscriptionError } = await supabaseAdmin
    .from("user_subscriptions")
    .select("stripe_customer_id,stripe_subscription_id,current_period_end")
    .eq("user_id", request.user_id)
    .maybeSingle();
  if (subscriptionError) throw subscriptionError;
  // M4 (b) : rien à résilier ni à rembourser. La demande reste ouverte et l'accès n'est pas touché :
  // l'opérateur la clôt lui-même (refus motivé, ou sans objet) après vérification.
  if (!subscription?.stripe_subscription_id || !subscription.stripe_customer_id) {
    throw new PublicApiError(
      "Aucun abonnement Stripe ni achat à l'unité à rembourser pour ce compte : rien n'a été modifié. Vérifiez la commande visée, puis clôturez la demande avec vos motifs.",
      409,
    );
  }

  let refundedCents = 0;
  let subscriptionCancelled = false;
  const notes: string[] = [];

  const stripe = getStripe();
  // Tout est lu avant d'agir : la dernière facture de l'abonnement avec ses paiements, et les
  // paiements du client avec leurs remboursements.
  const stripeSubscription = await stripe.subscriptions.retrieve(
    subscription.stripe_subscription_id,
    { expand: ["latest_invoice.payments"] },
  );
  const charges = await stripe.charges.list({
    customer: subscription.stripe_customer_id,
    limit: CUSTOMER_CHARGES_LIMIT,
    expand: ["data.refunds"],
  });
  if (charges.has_more) {
    throw new PublicApiError(
      `Plus de ${CUSTOMER_CHARGES_LIMIT} paiements pour ce client : rétractation à traiter dans Stripe, après lecture de ses remboursements.`,
      409,
    );
  }
  const item = stripeSubscription.items.data[0];
  const periodStart = item?.current_period_start
    ? new Date(item.current_period_start * 1000)
    : null;
  const periodEnd = item?.current_period_end ? new Date(item.current_period_end * 1000) : null;
  // La charge visée est celle de la dernière facture de l'abonnement, même déjà remboursée : une
  // relance ne se reporte jamais sur une autre charge du client.
  const charge = latestInvoiceCharge(stripeSubscription, charges.data);

  // Un remboursement déjà émis pour cette demande, cherché sur toutes les charges du client et pas
  // seulement sur la charge visée : une rétractation relancée (clôture de la demande en échec, double
  // clic, clé d'idempotence Stripe expirée) ne rembourse pas une seconde fois.
  const previousRefund = findWithdrawalRefund(charges.data, request.id);
  const submittedAt = new Date(request.submitted_at);
  // L'exécution ne touche qu'au contrat visé par la demande, et n'en rembourse que la dernière facture.
  // Une période commencée après l'envoi est celle d'un autre abonnement, ou d'un renouvellement qui
  // laisse aussi une facture antérieure à rendre.
  if (periodStart && submittedAt.getTime() < periodStart.getTime()) {
    throw new PublicApiError(
      [
        "Période d'abonnement commencée après l'envoi de la rétractation (renouvellement, ou nouvel abonnement) : rien n'a été modifié.",
        previousRefund && `Remboursement ${previousRefund.id} déjà émis pour cette demande.`,
        "À traiter dans Stripe si un paiement reste dû, puis clôturer à la main (docs/runbooks/ouverture-paiements.md, partie 7).",
      ]
        .filter(Boolean)
        .join(" "),
      409,
    );
  }
  // Stripe refuse de rembourser un paiement contesté : lu avant la résiliation, si un remboursement reste à émettre.
  if (charge?.disputed && !previousRefund) {
    const disputes = await disputeStatesOf(stripe, charge);
    if (!disputes.length || disputes.some((state) => state !== "cleared")) {
      throw new PublicApiError(
        `Paiement ${charge.id} contesté auprès de la banque (litige ouvert ou perdu) : rien n'a été modifié. À traiter dans Stripe (docs/runbooks/ouverture-paiements.md, partie 7).`,
        409,
      );
    }
  }

  if (stripeSubscription.status !== "canceled") {
    await stripe.subscriptions.cancel(stripeSubscription.id);
    subscriptionCancelled = true;
  }

  if (previousRefund) {
    notes.push(
      `Remboursement ${previousRefund.id} déjà émis pour cette rétractation (${previousRefund.amount} centimes) : aucun nouveau remboursement.`,
    );
  } else if (charge && periodStart && periodEnd) {
    const amount = computeWithdrawalRefundCents({
      chargedCents: charge.amount,
      alreadyRefundedCents: charge.amount_refunded,
      periodStart,
      periodEnd,
      submittedAt,
      mode: input.refundMode,
    });
    if (amount > 0) {
      await stripe.refunds.create(
        {
          charge: charge.id,
          amount,
          metadata: {
            reason: "contract_withdrawal",
            [WITHDRAWAL_REQUEST_METADATA_KEY]: request.id,
          },
        },
        { idempotencyKey: `immojudis-withdrawal-${request.id}` },
      );
      refundedCents = amount;
    }
    notes.push(`Charge ${charge.id} : ${charge.amount} centimes, remboursé ${amount}.`);
  } else {
    notes.push(
      "Aucun paiement remboursable (essai en cours, premier mois entièrement déduit d'achats à l'unité, ou dernière facture non réglée).",
    );
  }

  // The refund webhooks also end the access; do it now so the customer cannot
  // keep using the service between the two events.
  const { error: endError } = await supabaseAdmin
    .from("user_subscriptions")
    .update({ status: "cancelled", current_period_end: now.toISOString() })
    .eq("user_id", request.user_id);
  if (endError) throw endError;

  const updated = await closeWithdrawal({
    auth,
    request,
    note: [
      `Rétractation envoyée le ${submittedAt.toISOString()}, exécutée le ${now.toISOString()} (${input.refundMode}).`,
      subscriptionCancelled ? "Abonnement Stripe résilié." : "Abonnement déjà résilié.",
      ...notes,
    ],
    refundedCents,
    requesterNote: "Votre abonnement Analyse est résilié.",
  });
  return { request: updated, subscriptionCancelled, refundedCents };
}

/**
 * Clôt la demande : la note s'AJOUTE au journal opérateur (F3), l'identité vérifiée n'est pas touchée,
 * et l'email de clôture dit au demandeur ce qui a été fait.
 */
async function closeWithdrawal({
  auth,
  request,
  note,
  refundedCents,
  requesterNote,
}: {
  auth: SupabaseAuthContext;
  request: { id: string; operator_notes: string | null };
  note: string[];
  refundedCents: number;
  requesterNote?: string;
}): Promise<PrivacyRequestAdminSummary> {
  const refund =
    refundedCents > 0
      ? `Un remboursement de ${formatPriceWithCents(refundedCents / 100)} a été émis sur le moyen de paiement utilisé.`
      : null;
  return updatePrivacyRequestForAdmin({
    auth,
    input: {
      requestId: request.id,
      status: "completed",
      resolutionCode: "withdrawal_executed",
      operatorNotes: withOperatorNote(request.operator_notes, note.join(" ")),
      response: [requesterNote, refund].filter(Boolean).join(" ") || undefined,
    },
  });
}

/** Clé d'idempotence stable par achat : un achat n'est remboursé qu'une fois, quelle que soit la demande. */
function saleUnlockWithdrawalIdempotencyKey(purchaseId: string): string {
  return `immojudis-sale-unlock-withdrawal-${purchaseId}`;
}

/**
 * Rembourse le paiement d'un achat à l'unité (son PaymentIntent) : tout ce qui n'a pas déjà été rendu. Le webhook existant fait
 * le reste : `charge.refunded` est aiguillé par `payment_intent.metadata.purpose === "sale_unlock"` vers
 * l'achat seul (passage à `refunded`, retrait du déblocage), sans toucher l'abonnement ni
 * `user_subscriptions` (`handleChargeRefunded`, `billing-revocation.ts`).
 */
async function refundSaleUnlockPurchase({
  request,
  purchaseId,
  lateConfirmed,
  now,
}: {
  request: { id: string; userId: string; submittedAt: string };
  purchaseId: string;
  lateConfirmed: boolean;
  now: Date;
}): Promise<{ refundedCents: number; note: string }> {
  const { data: purchase, error } = await supabaseAdmin
    .from("sale_unlock_purchases")
    .select(
      "id,user_id,state,paid_at,payment_intent_id,amount_cents,deducted_checkout_session_id,deduction_reserved_token,deduction_reserved_at",
    )
    .eq("id", purchaseId)
    .maybeSingle();
  if (error) throw error;
  if (!purchase || purchase.user_id !== request.userId) {
    throw new PublicApiError("Achat à l'unité introuvable pour ce compte.", 409);
  }
  assertLateWithdrawalConfirmed(purchase.paid_at, request.submittedAt, lateConfirmed);
  if (purchase.state === "refunded") {
    return { refundedCents: 0, note: "Achat déjà remboursé : aucun nouveau remboursement." };
  }
  // Son prix a déjà été rendu par la remise sur le premier mois de l'abonnement : le rembourser aussi
  // le paierait deux fois. La rétractation porte alors sur l'abonnement.
  if (isDeductedPurchase(purchase)) {
    throw new PublicApiError(
      "Achat déduit du premier mois d'un abonnement : il n'est plus remboursable seul, rien n'a été remboursé. Traitez la rétractation de l'abonnement, ou clôturez la demande avec vos motifs.",
      409,
    );
  }
  if (hasLiveDeductionReservation(purchase, now)) {
    throw new PublicApiError(
      `Achat réservé pour la remise d'un paiement d'abonnement en cours : rien n'a été remboursé. Relancez une fois ce paiement abouti ou expiré (${ANALYSIS_CHECKOUT_EXPIRY_MINUTES} minutes au plus).`,
      409,
    );
  }
  if (purchase.state !== "paid" || !purchase.payment_intent_id) {
    throw new PublicApiError(
      `Achat à l'unité non remboursable en l'état (${purchase.state}) : à traiter dans Stripe.`,
      409,
    );
  }
  const stripe = getStripe();
  // Ce qui a déjà été rendu sur ce paiement (relance, geste fait à la main dans Stripe) compte : entier,
  // aucun nouveau remboursement ; partiel, seul le reste est rendu.
  const existing = await stripe.refunds.list({
    payment_intent: purchase.payment_intent_id,
    limit: 100,
  });
  const previous = existing.data.filter(
    (refund) => refund.status !== "failed" && refund.status !== "canceled",
  );
  const alreadyRefunded = previous.reduce((total, { amount }) => total + amount, 0);
  const previousIds = previous.map(({ id }) => id).join(", ");
  if (alreadyRefunded >= purchase.amount_cents) {
    return {
      refundedCents: 0,
      note: `Paiement déjà remboursé (${previousIds}, ${alreadyRefunded} centimes) : aucun nouveau remboursement.`,
    };
  }
  const refund = await stripe.refunds.create(
    {
      // Sans montant : Stripe rend ce qui reste du paiement, jamais plus que l'encaissé.
      payment_intent: purchase.payment_intent_id,
      metadata: {
        reason: "contract_withdrawal",
        [WITHDRAWAL_REQUEST_METADATA_KEY]: request.id,
        purchase_id: purchase.id,
      },
    },
    { idempotencyKey: saleUnlockWithdrawalIdempotencyKey(purchase.id) },
  );
  return {
    refundedCents: refund.amount,
    note: [
      `Paiement ${purchase.payment_intent_id} remboursé : ${refund.amount} centimes (${refund.id}).`,
      alreadyRefunded > 0 && `Déjà rendu avant : ${alreadyRefunded} centimes (${previousIds}).`,
    ]
      .filter(Boolean)
      .join(" "),
  };
}

/**
 * Délai de rétractation (`withdrawal-period.ts`), indicatif : dernier jour du délai, et moment où la
 * rétractation a été envoyée par rapport à lui (jamais le moment où l'opérateur la consulte). `null` :
 * conclusion du contrat inconnue.
 */
export type WithdrawalPeriodFacts = {
  lastDay: string;
  submittedAt: string;
  timing: WithdrawalTiming;
} | null;

function withdrawalPeriodFacts(
  concludedAt: string | null,
  submittedAt: string,
): WithdrawalPeriodFacts {
  const lastDay = withdrawalLastDay(concludedAt);
  const timing = withdrawalTiming(concludedAt, new Date(submittedAt));
  return lastDay && timing ? { lastDay, submittedAt, timing } : null;
}

/**
 * Une rétractation envoyée après le dernier jour du délai n'est exécutée qu'avec la confirmation de
 * l'opérateur (`confirmLateWithdrawal`), vérifiée avant toute action chez Stripe. Dans le délai, ou sans
 * date de conclusion connue, rien n'est exigé de plus.
 */
function assertLateWithdrawalConfirmed(
  concludedAt: string | null,
  submittedAt: string,
  confirmed: boolean,
): void {
  if (confirmed || !sentAfterLastDay(withdrawalTiming(concludedAt, new Date(submittedAt)))) return;
  throw new PublicApiError(
    "Rétractation envoyée après le dernier jour du délai : cochez la confirmation de plus pour exécuter le remboursement. Rien n'a été modifié.",
    409,
  );
}

export type ContractWithdrawalContext =
  | {
      target: "subscription";
      hasStripeSubscription: boolean;
      /** Un achat à l'unité a été déduit du premier mois : le mode `full` est proposé par défaut. */
      purchaseDeducted: boolean;
      /** Calculée depuis la date de souscription figée dans la demande. */
      withdrawalPeriod: WithdrawalPeriodFacts;
    }
  | {
      target: "sale_unlock_purchase";
      purchase: {
        id: string;
        state: string;
        paidAt: string | null;
        amountCents: number;
        currency: string;
        /** Calculée depuis le paiement de l'achat. */
        withdrawalPeriod: WithdrawalPeriodFacts;
        /** Une vente a été ouverte avec cet achat (vente achetée, ou crédit utilisé). */
        accessProvided: boolean;
        /** Déduit du premier mois d'un abonnement : plus remboursable seul (l'exécution est refusée). */
        deducted: boolean;
        /** Renonciation expresse cochée avant le paiement (preuve d'acceptation) ; `null` : introuvable. */
        waiverAcknowledged: boolean | null;
        /** Confirmation de commande envoyée (support durable) ; `null` : aucune trace. */
        confirmationSent: boolean | null;
      } | null;
    };

/**
 * Ce que l'opérateur doit voir avant de décider d'une rétractation : l'objet (abonnement ou achat), et
 * pour un achat les faits dont dépend la renonciation des CGU. Aucune décision n'est prise ici.
 */
export async function getContractWithdrawalContext({
  auth,
  requestId,
}: {
  auth: SupabaseAuthContext;
  requestId: string;
}): Promise<ContractWithdrawalContext> {
  assertAdmin(auth);
  const { data: request, error } = await supabaseAdmin
    .from("data_subject_requests")
    .select("id,request_type,user_id,metadata,submitted_at")
    .eq("id", requestId)
    .single();
  if (error) throw error;
  if (request.request_type !== "contract_withdrawal") {
    throw new PublicApiError("Cette demande n'est pas une rétractation.", 409);
  }
  const purchaseId = withdrawalPurchaseIdOf(request.metadata);
  if (!purchaseId) {
    const withdrawalPeriod = withdrawalPeriodFacts(
      withdrawalConclusionOf(withdrawalTargetOf(request.metadata)),
      request.submitted_at,
    );
    const contract = request.user_id
      ? await readAnalysisSubscriptionContract(request.user_id)
      : null;
    return {
      target: "subscription",
      hasStripeSubscription: contract !== null,
      purchaseDeducted: await hasPurchaseDeductedFrom(contract),
      withdrawalPeriod,
    };
  }
  const { data: purchase, error: purchaseError } = await supabaseAdmin
    .from("sale_unlock_purchases")
    .select(
      "id,user_id,state,paid_at,amount_cents,currency,commercial_acceptance_id,deducted_checkout_session_id",
    )
    .eq("id", purchaseId)
    .maybeSingle();
  if (purchaseError) throw purchaseError;
  if (!purchase || purchase.user_id !== request.user_id) {
    return { target: "sale_unlock_purchase", purchase: null };
  }
  const acceptanceId = purchase.commercial_acceptance_id;
  const [accessProvided, acceptance, confirmation] = await Promise.all([
    purchasesWithAccessProvided([purchase.id]),
    acceptanceId
      ? supabaseAdmin
          .from("commercial_acceptances")
          .select("evidence")
          .eq("id", acceptanceId)
          .maybeSingle()
      : Promise.resolve({ data: null, error: null }),
    acceptanceId
      ? supabaseAdmin
          .from("commercial_confirmation_deliveries")
          .select("status")
          .eq("acceptance_id", acceptanceId)
          .maybeSingle()
      : Promise.resolve({ data: null, error: null }),
  ]);
  if (acceptance.error) throw acceptance.error;
  if (confirmation.error) throw confirmation.error;
  return {
    target: "sale_unlock_purchase",
    purchase: {
      id: purchase.id,
      state: purchase.state,
      paidAt: purchase.paid_at,
      amountCents: purchase.amount_cents,
      currency: purchase.currency,
      withdrawalPeriod: withdrawalPeriodFacts(purchase.paid_at, request.submitted_at),
      accessProvided: accessProvided.has(purchase.id),
      deducted: isDeductedPurchase(purchase),
      waiverAcknowledged: acceptance.data
        ? withdrawalWaiverAcknowledged(acceptance.data.evidence)
        : null,
      confirmationSent: confirmation.data ? confirmation.data.status === "sent" : null,
    },
  };
}

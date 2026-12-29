import "server-only";
import { createHash } from "node:crypto";
import { assertAdminAuth } from "@/lib/admin-auth.server";
import type Stripe from "stripe";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import type { Database } from "@/integrations/supabase/types";
import { ANALYSIS_RECURRING_PRICE_CENTS } from "@/lib/analysis-offer";
import { analysisPriceId } from "@/lib/analysis-checkout-readiness";
import {
  ACCESS_PLAN_STATUSES,
  analysisSubscriptionPriceIds,
  getStripe,
  stripeAccessPeriodEndIso,
  stripeSubscriptionPlanStatus,
} from "@/lib/billing";
import type { BillingDiscrepancy, BillingDiscrepancyKind } from "@/lib/billing-discrepancy";
import {
  disputeHoldsReleasable,
  disputePauseIdOf,
  paymentConcernsSubscription,
  releasableDisputeHold,
} from "@/lib/billing-dispute-collection";
import { SALE_UNLOCK_PAYMENT_PURPOSE } from "@/lib/billing-sale-unlock";
import {
  KNOWN_OPEN_DISPUTE_STATUSES,
  PAYMENT_READ_OPTIONS,
  stripeDisputeStatusToPaymentState,
  stripeObjectId,
  stripeSubscriptionTerminated,
} from "@/lib/billing-stripe";
import { listOverdueConfirmations } from "@/lib/commercial-confirmation-delivery";
import { serverEnv } from "@/lib/env";
import { asRecordOrNull, numberValue, stringValue } from "@/lib/guards";
import {
  MANUAL_GRANT_COLUMNS,
  manualGrantInEffectSince,
  type ManualGrantRow,
} from "@/lib/manual-grant";
import { OPERATIONAL_ALERT_IDENTIFIERS_KEY } from "@/lib/operational-alert-identifiers";
import { isPlanPeriodActive, pastDueGraceEnd } from "@/lib/plans";

/**
 * Rapprochement en LECTURE SEULE entre les abonnements Stripe et les droits en base.
 *
 * Il signale les écarts (un client qui paie sans accès, un accès sans abonnement payant, un Price
 * inconnu, un compte qui ne correspond pas) et ne corrige rien : ni Stripe ni la base ne sont
 * modifiés. La correction reste une décision humaine (portail Stripe, attribution admin).
 *
 * Les droits accordés à la main sans abonnement Stripe sont hors périmètre. Une attribution posée
 * sur une ligne qui garde ses identifiants Stripe est un écart attendu tant qu'elle est en vigueur et
 * que Stripe avait déjà cessé d'ouvrir l'accès avant elle.
 *
 * Achats à l'unité : une session `sale_unlock` payée chez Stripe sans achat payé en base, un achat
 * déduit d'un premier mois d'abonnement puis remboursé, contesté ou perdu en litige (le client aurait
 * la déduction et le remboursement), et un achat contesté en base dont la contestation est close chez
 * Stripe.
 *
 * Remboursements : ceux que la banque a refusés après coup, abonnement et achat à l'unité confondus.
 *
 * Droits de la clé Stripe : une lecture témoin vérifie qu'elle lit les PaymentIntents, les charges et les litiges.
 *
 * Confirmations de commande : celles qui ne sont pas parties avec certitude un jour après la commande.
 *
 * Contestation d'un paiement de l'abonnement (`billing-dispute-collection.ts`) : une suspension des
 * prélèvements n'est attendue que si elle porte notre repère, annule les factures (`void`) sans date
 * de reprise, qu'un litige du compte est ouvert en base et confirmé ouvert chez Stripe, et que la
 * ligne est en pause. Toute autre suspension, un litige ouvert sans suspension, une facture retenue
 * qui aurait dû être relâchée et une facture relancée pendant la suspension alertent.
 */
export type SubscriptionRow = Pick<
  Database["public"]["Tables"]["user_subscriptions"]["Row"],
  "user_id" | "stripe_customer_id" | "stripe_subscription_id" | "stripe_event_created"
> &
  ManualGrantRow;

const SUBSCRIPTION_ROW_COLUMNS = `user_id,stripe_customer_id,stripe_subscription_id,stripe_event_created,${MANUAL_GRANT_COLUMNS}`;

export type StripeSubscriptionView = {
  id: string;
  customerId: string | null;
  userId: string | null;
  stripeStatus: Stripe.Subscription.Status;
  /** État converti comme le webhook le fait (`stripeSubscriptionPlanStatus`). */
  planStatus: string;
  /** Encaissement suspendu chez Stripe (`pause_collection`), déjà compté dans `planStatus`. */
  collectionPaused: boolean;
  /**
   * La suspension porte le repère d'un litige (`disputePauseIdOf`) : posée par le webhook, pas à la
   * main. Le litige du repère peut être clos (suspension reposée pour un autre litige du compte) :
   * seul compte qu'il y ait un repère.
   */
  collectionPausedForDispute: boolean;
  /** Comportement de la suspension (`pause_collection.behavior`) ; `null` sans suspension. */
  collectionPauseBehavior: Stripe.Subscription.PauseCollection.Behavior | null;
  /** Date de reprise de la suspension (`pause_collection.resumes_at`), ISO ; `null` sans date. */
  collectionResumesAt: string | null;
  /** La reprise relâcherait ses factures retenues pour un litige (`disputeHoldsReleasable`). */
  disputeHoldsReleasable: boolean;
  currentPeriodEnd: string | null;
  priceId: string | null;
  /** Montant unitaire du Price en centimes (`null` : inconnu ou tarification à paliers). */
  priceAmountCents?: number | null;
  /** Fin d'un abonnement terminé chez Stripe (`ended_at`, sinon `canceled_at`), ISO. */
  endedAt?: string | null;
};

const ACCESS_STRIPE_STATUSES = new Set(["trialing", "active", "past_due"]);
/**
 * Vivant chez Stripe sans ouvrir l'accès, et qui peut reprendre : un écart seulement quand ni l'abonnement
 * ni son client ni son compte n'ont de ligne (compte supprimé). `incomplete` n'y est pas : Stripe le clôt en 23 heures.
 */
const DORMANT_STRIPE_STATUSES = new Set(["unpaid", "paused"]);

/**
 * L'abonnement ouvre-t-il l'accès, comme la base le lirait ? La décision part de l'état converti
 * comme le webhook le fait (`planStatus`), qui met déjà en pause un abonnement dont l'encaissement
 * est suspendu. Un impayé (`past_due`) n'ouvre l'accès que pendant le délai de grâce de
 * `isPlanPeriodActive`, compté depuis la fin de période que le webhook enregistre
 * (`stripeAccessPeriodEndIso`) : au-delà, Stripe relance encore mais la base a coupé.
 */
function stripeViewGrantsAccess(view: StripeSubscriptionView, now: Date): boolean {
  if (!ACCESS_PLAN_STATUSES.has(view.planStatus)) return false;
  return (
    view.planStatus !== "past_due" ||
    isPlanPeriodActive(view.planStatus, view.currentPeriodEnd, now)
  );
}

/**
 * Moment où Stripe a cessé d'ouvrir l'accès d'un abonnement qui ne l'ouvre plus : fin du délai de
 * grâce pour un impayé, fin de l'abonnement sinon. `null` quand Stripe ne le dit pas, et pour un
 * abonnement vivant dont l'encaissement est suspendu : l'accès reprend à la levée, sa fin n'est pas
 * connue.
 */
function stripeAccessEndedAt(view: StripeSubscriptionView): number | null {
  if (view.collectionPaused && !stripeSubscriptionTerminated(view.stripeStatus)) return null;
  const end =
    view.stripeStatus === "past_due" ? pastDueGraceEnd(view.currentPeriodEnd) : view.endedAt;
  const time = end ? Date.parse(end) : NaN;
  return Number.isFinite(time) ? time : null;
}

/**
 * Écart d'une ligne qui ouvre l'accès sans abonnement Stripe actif. Une attribution manuelle en
 * vigueur le rend attendu, sauf si Stripe ouvrait encore l'accès au moment de l'attribution (ou si
 * ce moment est inconnu) : Stripe a alors cessé après elle, ce que l'attribution ne couvrait pas.
 */
function databaseAccessDiscrepancy(
  row: SubscriptionRow,
  subscription: StripeSubscriptionView | undefined,
  detail: string,
): BillingDiscrepancy {
  const kind = subscription ? "database_access_stripe_closed" : "database_access_stripe_missing";
  const grantedAt = manualGrantInEffectSince(row);
  const stripeEndedAt = subscription ? stripeAccessEndedAt(subscription) : null;
  const coveredByGrant =
    grantedAt !== null && (!subscription || (stripeEndedAt !== null && stripeEndedAt < grantedAt));
  const base = {
    stripeSubscriptionId: row.stripe_subscription_id,
    userId: row.user_id,
  };
  if (coveredByGrant) {
    return {
      ...base,
      kind: "manual_grant_override",
      detail: `Attribution manuelle en vigueur (${kind}) : ${detail}`,
    };
  }
  return {
    ...base,
    kind,
    detail:
      grantedAt === null
        ? detail
        : `${detail} Attribution manuelle antérieure à la fin de l'accès chez Stripe, ou fin inconnue : elle ne couvre pas cet écart.`,
  };
}

export function stripeSubscriptionView(subscription: Stripe.Subscription): StripeSubscriptionView {
  const planStatus = stripeSubscriptionPlanStatus(subscription);
  const customer = subscription.customer;
  const endedUnix = subscription.ended_at ?? subscription.canceled_at;
  const resumesUnix = subscription.pause_collection?.resumes_at;
  return {
    id: subscription.id,
    customerId: typeof customer === "string" ? customer : (customer?.id ?? null),
    userId: subscription.metadata?.user_id || null,
    stripeStatus: subscription.status,
    planStatus,
    collectionPaused: subscription.pause_collection != null,
    collectionPausedForDispute: disputePauseIdOf(subscription) !== null,
    collectionPauseBehavior: subscription.pause_collection?.behavior ?? null,
    collectionResumesAt: resumesUnix ? new Date(resumesUnix * 1000).toISOString() : null,
    disputeHoldsReleasable: disputeHoldsReleasable(subscription),
    currentPeriodEnd: stripeAccessPeriodEndIso(subscription, planStatus),
    priceId: subscription.items.data[0]?.price?.id ?? null,
    priceAmountCents: subscription.items.data[0]?.price?.unit_amount ?? null,
    endedAt: endedUnix ? new Date(endedUnix * 1000).toISOString() : null,
  };
}

/**
 * Encaissement suspendu chez Stripe sur un abonnement qui n'est pas terminé. Jamais attendu à ce
 * stade : une suspension posée pour un litige ne le devient qu'une fois le litige confirmé ouvert
 * (`classifyByPaymentLifecycle`), et seulement telle que le webhook la pose (`void`, sans date de
 * reprise). Une date de reprise ferait reprendre les prélèvements à cette date, même en pleine
 * contestation ; un autre comportement garderait des factures à prélever. La suspension d'un litige
 * ainsi modifiée a son propre type, jamais attendu ; une suspension posée à la main alerte déjà, son
 * détail donne la date.
 */
function collectionPauseDiscrepancy(
  subscription: StripeSubscriptionView,
  row: SubscriptionRow | undefined,
): BillingDiscrepancy {
  const resumes = subscription.collectionResumesAt
    ? `reprise prévue le ${subscription.collectionResumesAt}`
    : "sans date de reprise";
  const state = `Prélèvements suspendus chez Stripe (statut ${subscription.stripeStatus}, ${resumes}). Base : ${row ? `${row.plan_code} / ${row.status}` : "aucune ligne"}.`;
  const base = {
    stripeSubscriptionId: subscription.id,
    userId: row?.user_id ?? subscription.userId,
  };
  if (!subscription.collectionPausedForDispute) {
    return {
      ...base,
      kind: "stripe_collection_paused_manually",
      detail: `${state} Suspension posée à la main, sans repère de litige : l'accès reste coupé tant qu'elle dure. La lever ou résilier l'abonnement, après avoir vérifié qu'aucun litige n'est ouvert.`,
    };
  }
  const changes = [
    ...(subscription.collectionResumesAt
      ? [
          "date de reprise (Stripe reprendra les prélèvements à cette date, même si la contestation est encore en cours) : retirer la date",
        ]
      : []),
    ...(subscription.collectionPauseBehavior !== "void"
      ? [
          `comportement ${subscription.collectionPauseBehavior} au lieu de « annuler les factures » : remettre « annuler les factures »`,
        ]
      : []),
  ];
  if (changes.length > 0) {
    return {
      ...base,
      kind: "stripe_dispute_pause_misconfigured",
      detail: `${state} Suspension posée pour un litige puis modifiée : ${changes.join(" ; ")}.`,
    };
  }
  return { ...base, kind: "stripe_dispute_pause_unconfirmed", detail: state };
}

/** Pur : compare les deux côtés, sans accès réseau ni écriture. */
export function compareStripeWithDatabase({
  stripeSubscriptions,
  rows,
  dormantAccountIds = [],
  acceptedPriceIds,
  currentPriceId = null,
  listComplete = true,
  now = new Date(),
}: {
  stripeSubscriptions: StripeSubscriptionView[];
  /** Lignes qui portent un abonnement Stripe. */
  rows: SubscriptionRow[];
  /** Comptes d'abonnements impayés ou en pause qui ont une ligne, même sans abonnement Stripe. */
  dormantAccountIds?: string[];
  acceptedPriceIds: string[];
  /** Price courant (`STRIPE_ANALYSIS_PRICE_ID`) : son montant doit valoir 59 € (comme `isRecognisedAnalysisPrice`). */
  currentPriceId?: string | null;
  /** Faux quand la liste Stripe est tronquée : un abonnement absent de la liste n'est alors pas « inconnu de Stripe ». */
  listComplete?: boolean;
  now?: Date;
}): BillingDiscrepancy[] {
  const discrepancies: BillingDiscrepancy[] = [];
  const rowsBySubscription = new Map(
    rows.flatMap((row) =>
      row.stripe_subscription_id ? [[row.stripe_subscription_id, row] as const] : [],
    ),
  );
  const rowsByCustomer = new Map(
    rows.flatMap((row) => (row.stripe_customer_id ? [[row.stripe_customer_id, row] as const] : [])),
  );
  const stripeById = new Map(stripeSubscriptions.map((item) => [item.id, item]));
  const accountsWithRow = new Set([...rows.map((row) => row.user_id), ...dormantAccountIds]);

  for (const subscription of stripeSubscriptions) {
    const row = rowsBySubscription.get(subscription.id);
    if (subscription.collectionPaused && !stripeSubscriptionTerminated(subscription.stripeStatus)) {
      discrepancies.push(collectionPauseDiscrepancy(subscription, row));
    }
    const sameCustomer =
      !row && subscription.customerId ? rowsByCustomer.get(subscription.customerId) : undefined;
    const dormantWithoutAccount =
      DORMANT_STRIPE_STATUSES.has(subscription.stripeStatus) &&
      !row &&
      !sameCustomer &&
      !(subscription.userId && accountsWithRow.has(subscription.userId));
    if (!ACCESS_STRIPE_STATUSES.has(subscription.stripeStatus) && !dormantWithoutAccount) continue;
    // Fermé par défaut (n° 47), comme `isAnalysisSubscriptionPrice` : sans Price configuré ou sans
    // Price sur l'abonnement, rien n'est reconnu et l'écart est signalé.
    const priceKnown =
      Boolean(subscription.priceId) &&
      acceptedPriceIds.includes(subscription.priceId!) &&
      (subscription.priceId !== currentPriceId ||
        subscription.priceAmountCents === ANALYSIS_RECURRING_PRICE_CENTS);
    if (!priceKnown) {
      discrepancies.push({
        kind: "unknown_price",
        stripeSubscriptionId: subscription.id,
        userId: row?.user_id ?? subscription.userId,
        detail: `Price ${subscription.priceId ?? "(aucun)"} absent de STRIPE_ANALYSIS_PRICE_ID et STRIPE_ANALYSIS_LEGACY_PRICE_IDS : l'accès est refusé à ce client.`,
      });
    }
    if (!row) {
      discrepancies.push({
        kind: "stripe_access_without_row",
        stripeSubscriptionId: subscription.id,
        userId: sameCustomer?.user_id ?? subscription.userId,
        detail: sameCustomer
          ? `La ligne du compte porte l'abonnement ${sameCustomer.stripe_subscription_id ?? "(aucun)"}, pas celui-ci.`
          : "Aucune ligne en base pour cet abonnement.",
      });
      continue;
    }
    if (subscription.userId && subscription.userId !== row.user_id) {
      discrepancies.push({
        kind: "user_mismatch",
        stripeSubscriptionId: subscription.id,
        userId: row.user_id,
        detail: `Stripe indique le compte ${subscription.userId}, la base le compte ${row.user_id}.`,
      });
    }
    if (
      priceKnown &&
      stripeViewGrantsAccess(subscription, now) &&
      (row.plan_code !== "analyse" || !isPlanPeriodActive(row.status, row.current_period_end, now))
    ) {
      discrepancies.push({
        kind: "stripe_access_database_closed",
        stripeSubscriptionId: subscription.id,
        userId: row.user_id,
        detail: `Stripe : ${subscription.stripeStatus}. Base : ${row.plan_code} / ${row.status}, fin de période ${row.current_period_end ?? "non définie"}.`,
      });
    }
  }

  for (const row of rows) {
    const subscriptionId = row.stripe_subscription_id;
    if (!subscriptionId || row.plan_code !== "analyse") continue;
    if (!isPlanPeriodActive(row.status, row.current_period_end, now)) continue;
    const subscription = stripeById.get(subscriptionId);
    if (!subscription) {
      // Liste tronquée : l'abonnement peut exister au-delà de la dernière page lue.
      if (!listComplete) continue;
      discrepancies.push(
        databaseAccessDiscrepancy(
          row,
          undefined,
          "La base ouvre l'accès, Stripe ne connaît pas (ou plus) cet abonnement.",
        ),
      );
    } else if (!stripeViewGrantsAccess(subscription, now)) {
      discrepancies.push(
        databaseAccessDiscrepancy(
          row,
          subscription,
          `La base ouvre l'accès (${row.status}), l'abonnement Stripe est ${subscription.stripeStatus}${subscription.collectionPaused ? " (encaissement suspendu)" : ""}.`,
        ),
      );
    }
  }

  return discrepancies;
}

/** Ligne de `stripe_payment_lifecycle` lue par le rapprochement. */
export type PaymentLifecycleRow = {
  user_id: string;
  payment_intent_id: string;
  state: string;
  last_event_created: number;
  /** Abonnement que ce paiement a payé ; vide, l'état vaut pour tout le compte. */
  stripe_subscription_id: string | null;
};

/**
 * États d'un paiement inversé qui interdisent de rouvrir l'accès. Règle reprise de
 * `public.apply_stripe_subscription_state` (migration `20270105001400_payment_state_follows_its_subscription.sql`) :
 * un état d'abonnement qui ouvre l'accès est refusé (`payment_reversed`) quand un paiement de
 * l'abonnement (`paymentConcernsSubscription`) est `refunded` ou `dispute_lost` avec
 * `last_event_created >= coalesce(stripe_event_created, 0)` de la ligne. Un test compare cette règle à la migration.
 */
export const REVERSED_PAYMENT_STATES: ReadonlySet<string> = new Set(["refunded", "dispute_lost"]);

/**
 * Litige ouvert : au moins un paiement de l'abonnement dans cet état. Même règle que
 * `subscriptionHasOpenPaymentDispute` (`billing-dispute-collection.ts`), qui garde la ligne en
 * pause ; un test les compare. Un litige relu chez Stripe est ouvert sur un statut ouvert connu
 * (`KNOWN_OPEN_DISPUTE_STATUSES`), clos sur un statut que le webhook n'écrit pas dans cet état
 * (`stripeDisputeStatusToPaymentState`).
 */
export const OPEN_DISPUTE_STATE = "disputed";

/**
 * Écarts que le cycle de vie des paiements du compte explique peut-être : client prélevé sans accès
 * (remboursement, litige), prélèvements suspendus pour un litige.
 */
const LIFECYCLE_EXPLAINED_KINDS: ReadonlySet<BillingDiscrepancyKind> = new Set([
  "stripe_access_database_closed",
  "stripe_dispute_pause_unconfirmed",
]);

function lifecycleExplainedUserId(discrepancy: BillingDiscrepancy): string | null {
  return LIFECYCLE_EXPLAINED_KINDS.has(discrepancy.kind) ? discrepancy.userId : null;
}

function paymentLifecycleUserIds(discrepancies: BillingDiscrepancy[]): string[] {
  return [
    ...new Set(discrepancies.flatMap((discrepancy) => lifecycleExplainedUserId(discrepancy) ?? [])),
  ];
}

/**
 * État des litiges relus chez Stripe, par paiement (`pi_…`). Un paiement absent des deux ensembles
 * n'a pas été relu (lecture en échec, plafond atteint, aucun litige rendu, statut inconnu) : sa
 * suspension n'est pas attendue.
 */
export type StripeDisputeReading = { open: ReadonlySet<string>; closed: ReadonlySet<string> };

/**
 * Paiements à relire chez Stripe : ceux en litige ouvert en base des comptes dont les prélèvements
 * sont suspendus pour un litige. Le compte prélevé sans accès n'en a pas besoin : il alerte quel que
 * soit l'état du litige.
 */
function disputedPaymentIntentsToRead(
  discrepancies: BillingDiscrepancy[],
  lifecycle: PaymentLifecycleRow[],
): string[] {
  const users = new Set(
    discrepancies.flatMap((discrepancy) =>
      discrepancy.kind === "stripe_dispute_pause_unconfirmed" && discrepancy.userId
        ? [discrepancy.userId]
        : [],
    ),
  );
  return [
    ...new Set(
      lifecycle
        .filter((payment) => users.has(payment.user_id) && payment.state === OPEN_DISPUTE_STATE)
        .map((payment) => payment.payment_intent_id),
    ),
  ];
}

/**
 * Pur : précise les écarts que le cycle de vie des paiements explique. Seuls comptent les paiements de
 * l'abonnement de l'écart, et ceux sans abonnement connu.
 *
 * - Remboursement ou litige perdu plus récent que le dernier état d'abonnement appliqué : la base a
 *   coupé l'accès et refuse de le rouvrir ; il faut résilier chez Stripe, pas rétablir l'accès.
 * - Prélèvements suspendus pour un litige : attendus seulement si un litige de l'abonnement est
 *   ouvert en base, confirmé ouvert chez Stripe (`disputes`), et si la ligne, quand elle porte cet
 *   abonnement, est en pause. Sinon l'écart reste une alerte et son détail dit pourquoi (litige perdu compris).
 * - Client prélevé sans accès pendant un litige ouvert, ligne en pause : les prélèvements n'ont pas
 *   été suspendus (pose en échec, suspension levée à la main) ; alerte.
 */
export function classifyByPaymentLifecycle({
  discrepancies,
  rows,
  lifecycle,
  disputes,
}: {
  discrepancies: BillingDiscrepancy[];
  rows: Pick<
    SubscriptionRow,
    "user_id" | "status" | "stripe_event_created" | "stripe_subscription_id"
  >[];
  lifecycle: PaymentLifecycleRow[];
  disputes: StripeDisputeReading;
}): BillingDiscrepancy[] {
  const rowsByUser = new Map(rows.map((row) => [row.user_id, row]));
  return discrepancies.map((discrepancy) => {
    const userId = lifecycleExplainedUserId(discrepancy);
    if (!userId) return discrepancy;
    const row = rowsByUser.get(userId);
    const subscriptionEventCreated = row?.stripe_event_created ?? 0;
    const payments = lifecycle.filter(
      (payment) =>
        payment.user_id === userId &&
        paymentConcernsSubscription(payment, discrepancy.stripeSubscriptionId),
    );
    // La ligne n'est en pause que pour le litige de l'abonnement qu'elle porte.
    const carriesOther =
      row != null && row.stripe_subscription_id !== discrepancy.stripeSubscriptionId;
    const explained = (kind: BillingDiscrepancyKind, cause: string): BillingDiscrepancy => ({
      ...discrepancy,
      kind,
      detail: `${discrepancy.detail} ${cause}`,
    });
    if (
      payments.some(
        (payment) =>
          REVERSED_PAYMENT_STATES.has(payment.state) &&
          payment.last_event_created >= subscriptionEventCreated,
      )
    ) {
      return explained(
        "stripe_active_after_payment_reversal",
        "Paiement remboursé ou perdu en litige après le dernier état d'abonnement : résilier chez Stripe, ne pas rouvrir l'accès.",
      );
    }
    const disputed = payments
      .filter((payment) => payment.state === OPEN_DISPUTE_STATE)
      .map((payment) => payment.payment_intent_id);
    if (discrepancy.kind === "stripe_dispute_pause_unconfirmed") {
      if (disputed.length === 0) {
        // Un litige perdu ne compte que sans litige ouvert : un ancien litige perdu d'un compte
        // réabonné ne dit rien d'un nouveau litige.
        return explained(
          discrepancy.kind,
          payments.some((payment) => payment.state === "dispute_lost")
            ? "Aucun litige ouvert en base, et un litige perdu sur le compte : vérifier dans Stripe l'issue du litige de cette suspension. Perdu : résilier l'abonnement, ne pas lever la suspension. Gagné : renvoyer l'événement charge.dispute.closed."
            : "Aucun litige ouvert en base : la suspension aurait dû être levée à la clôture du litige (événement de clôture en échec ou jamais reçu).",
        );
      }
      if (!carriesOther && row?.status !== "paused") {
        return explained(
          discrepancy.kind,
          "Litige ouvert en base, mais la ligne n'est pas en pause : vérifier l'abonnement avec le développeur.",
        );
      }
      if (disputed.some((paymentIntent) => disputes.open.has(paymentIntent))) {
        return explained(
          "stripe_collection_paused_dispute_open",
          "Litige ouvert, confirmé chez Stripe : prélèvements suspendus jusqu'à sa clôture, rien à faire.",
        );
      }
      if (disputed.every((paymentIntent) => disputes.closed.has(paymentIntent))) {
        return explained(
          discrepancy.kind,
          "Litige clos chez Stripe, clôture non reçue : renvoyer l'événement charge.dispute.closed.",
        );
      }
      return explained(
        discrepancy.kind,
        "Litige non confirmé chez Stripe (lecture en échec, plafond de lecture atteint, statut inconnu ou litige introuvable) : vérifier son état dans Stripe.",
      );
    }
    if (disputed.length === 0) return discrepancy;
    if (row?.status !== "paused") {
      return explained(
        discrepancy.kind,
        "Litige ouvert, mais la ligne n'est pas en pause : fermée pour une autre raison.",
      );
    }
    return explained(
      "stripe_active_payment_disputed",
      "Litige ouvert en base, mais Stripe prélève encore : les prélèvements ne sont pas suspendus. Renvoyer l'événement charge.dispute.created s'il est en échec, sinon poser la suspension à la main ; si le litige est clos chez Stripe, renvoyer l'événement de clôture.",
    );
  });
}

/** Relectures de litiges chez Stripe au plus par passage : au-delà, le rapport le signale (`truncated`). */
const MAX_DISPUTE_READS = 50;
/**
 * Durée maximale d'une relecture de litige, sans nouvel essai (`maxNetworkRetries: 0`) : au-delà, le
 * paiement n'est pas relu et l'écart de sa suspension alerte.
 */
const DISPUTE_READ_TIMEOUT_MS = 10_000;

/**
 * Champs d'une erreur Stripe qui disent sa cause sans recopier le message : type, statut HTTP, code
 * (`name` vaut toujours « Error »).
 */
function stripeErrorFields(error: unknown) {
  const record = asRecordOrNull(error);
  return {
    type: stringValue(record?.type),
    statusCode: numberValue(record?.statusCode),
    code: stringValue(record?.code),
  };
}

/**
 * Relit chez Stripe les litiges de ces paiements. Seuls comptent les litiges du paiement demandé.
 * Ouvert : un litige au statut ouvert connu (`KNOWN_OPEN_DISPUTE_STATUSES`). Clos : tous ses litiges
 * clos, liste complète. Un paiement non relu (identifiant qui n'est pas un `pi_…`, plafond atteint,
 * erreur de lecture, statut inconnu, aucun litige rendu) n'entre dans aucun ensemble : la suspension
 * de son abonnement alerte au lieu de passer pour attendue, et le reste du rapprochement continue.
 */
async function readStripeDisputes(paymentIntentIds: string[]): Promise<{
  reading: StripeDisputeReading;
  truncated: boolean;
  failures: number;
}> {
  const open = new Set<string>();
  const closed = new Set<string>();
  let failures = 0;
  const readable = paymentIntentIds.filter((paymentIntent) => paymentIntent.startsWith("pi_"));
  for (const paymentIntent of readable.slice(0, MAX_DISPUTE_READS)) {
    try {
      const page = await getStripe().disputes.list(
        { payment_intent: paymentIntent, limit: 10 },
        { timeout: DISPUTE_READ_TIMEOUT_MS, maxNetworkRetries: 0 },
      );
      const statuses = page.data
        .filter((dispute) => stripeObjectId(dispute.payment_intent) === paymentIntent)
        .map((dispute) => dispute.status);
      if (statuses.some((status) => KNOWN_OPEN_DISPUTE_STATUSES.has(status))) {
        open.add(paymentIntent);
      } else if (
        !page.has_more &&
        statuses.length > 0 &&
        statuses.every((status) => stripeDisputeStatusToPaymentState(status) !== OPEN_DISPUTE_STATE)
      ) {
        closed.add(paymentIntent);
      }
    } catch (error) {
      failures += 1;
      console.warn("[billing] reconciliation: Stripe dispute read failed", {
        paymentIntent,
        ...stripeErrorFields(error),
      });
    }
  }
  return {
    reading: { open, closed },
    truncated: readable.length > MAX_DISPUTE_READS,
    failures,
  };
}

/**
 * Facture ouverte lue pour les contrôles de litige : retenue pour un litige (`releasableDisputeHold`,
 * seule lecture du repère de facture), ou relancée automatiquement par Stripe (`auto_advance`).
 */
export type OpenInvoice = {
  id: string;
  subscriptionId: string | null;
  heldForDispute: boolean;
  collecting: boolean;
};

/**
 * Pur : les factures ouvertes et les suspensions pour un litige.
 *
 * - Facture retenue pour un litige dont l'abonnement vit sans suspension ni résiliation programmée
 *   (`disputeHoldsReleasable`) : elle aurait dû être relâchée à la clôture du litige (ou la
 *   suspension a été levée à la main pendant le litige). Un abonnement terminé, suspendu ou en
 *   résiliation programmée garde ses factures retenues : rien à signaler.
 * - Facture relancée par Stripe sur un abonnement vivant suspendu pour un litige, résiliation
 *   programmée comprise : elle aurait dû être retenue à l'ouverture du litige.
 */
export function compareOpenInvoices({
  invoices,
  stripeSubscriptions,
  listComplete = true,
}: {
  invoices: OpenInvoice[];
  stripeSubscriptions: StripeSubscriptionView[];
  /** Faux quand la liste des abonnements est tronquée : un abonnement absent n'est pas « introuvable ». */
  listComplete?: boolean;
}): BillingDiscrepancy[] {
  const stripeById = new Map(stripeSubscriptions.map((item) => [item.id, item]));
  return invoices.flatMap((invoice): BillingDiscrepancy[] => {
    const subscription = invoice.subscriptionId
      ? stripeById.get(invoice.subscriptionId)
      : undefined;
    if (invoice.heldForDispute) {
      if (subscription) {
        if (!subscription.disputeHoldsReleasable) return [];
        return [
          {
            kind: "stripe_invoice_held_without_suspension",
            stripeSubscriptionId: subscription.id,
            userId: subscription.userId,
            detail: `Facture ${invoice.id} retenue pour un litige (relances arrêtées), abonnement ${subscription.stripeStatus} sans suspension ni résiliation programmée : ses relances auraient dû reprendre à la clôture du litige, ou la suspension a été levée à la main pendant le litige.`,
          },
        ];
      }
      if (invoice.subscriptionId && !listComplete) return [];
      return [
        {
          kind: "stripe_invoice_held_without_suspension",
          stripeSubscriptionId: invoice.subscriptionId,
          userId: null,
          detail: `Facture ${invoice.id} retenue pour un litige, abonnement ${invoice.subscriptionId ?? "(aucun)"} introuvable chez Stripe.`,
        },
      ];
    }
    if (
      !invoice.collecting ||
      !subscription?.collectionPausedForDispute ||
      stripeSubscriptionTerminated(subscription.stripeStatus)
    ) {
      return [];
    }
    return [
      {
        kind: "stripe_invoice_collecting_during_dispute",
        stripeSubscriptionId: subscription.id,
        userId: subscription.userId,
        detail: `Facture ${invoice.id} ouverte aux relances automatiques, abonnement ${subscription.stripeStatus} suspendu pour un litige : Stripe relance cette facture pendant la contestation. Arrêter ses relances.`,
      },
    ];
  });
}

/**
 * Factures ouvertes de tout le compte Stripe utiles aux contrôles de litige : retenues pour un litige,
 * ou relancées automatiquement. Un brouillon retenu le reste à la reprise : il n'est pas lu. Au-delà
 * de `MAX_STRIPE_PAGES` pages, le rapport le signale (`truncated`).
 */
async function listOpenInvoices(): Promise<{ invoices: OpenInvoice[]; truncated: boolean }> {
  const stripe = getStripe();
  const invoices: OpenInvoice[] = [];
  let startingAfter: string | undefined;
  for (let page = 0; page < MAX_STRIPE_PAGES; page += 1) {
    const result = await stripe.invoices.list({
      status: "open",
      limit: 100,
      ...(startingAfter ? { starting_after: startingAfter } : {}),
    });
    for (const invoice of result.data) {
      const heldForDispute = releasableDisputeHold(invoice);
      const collecting = invoice.auto_advance !== false;
      if (!heldForDispute && !collecting) continue;
      invoices.push({
        id: invoice.id,
        subscriptionId: stripeObjectId(invoice.parent?.subscription_details?.subscription),
        heldForDispute,
        collecting,
      });
    }
    startingAfter = result.data.at(-1)?.id;
    if (!result.has_more || !startingAfter) return { invoices, truncated: false };
  }
  return { invoices, truncated: true };
}

/** Session Checkout d'achat à l'unité payée chez Stripe. */
export type SaleUnlockPaidSession = { id: string; userId: string | null };

/** Ligne de `sale_unlock_purchases` lue par le rapprochement. */
export type SaleUnlockPurchaseRow = {
  id: string;
  /** Nul : compte supprimé, achat détaché. */
  user_id: string | null;
  checkout_session_id: string | null;
  state: string;
  deducted_checkout_session_id: string | null;
  /** Paiement confirmé après la suppression du compte : rien n'a été débloqué. */
  paid_after_detachment: boolean;
  updated_at: string;
};

/**
 * États d'un achat déduit d'un premier mois qui ne justifient plus la déduction : le client garderait
 * la remise et le remboursement (ou le montant contesté).
 */
const DEDUCTION_REVERSAL_STATES = new Map([
  ["refunded", "remboursé"],
  ["disputed", "contesté (litige ouvert)"],
  ["dispute_lost", "perdu en litige"],
]);

/** États d'un achat dont le paiement a été enregistré (payé, puis éventuellement remboursé ou contesté). */
const RECORDED_PAYMENT_STATES = new Set(["paid", "refunded", "disputed", "dispute_lost"]);

/**
 * Un achat déduit puis inversé reste signalé 8 jours après la dernière écriture de sa ligne
 * (`updated_at`, posé par le déclencheur `sale_unlock_purchases_updated_at`). En général c'est le
 * moment où la base a appris l'inversion ; un nouvel événement de litige, ou la suppression de la vente
 * liée (`sale_id` remis à vide), relance la fenêtre sans nouvelle inversion. La procédure demande de
 * le traiter dans la semaine ; le huitième jour couvre un contrôle quotidien manqué. Pas
 * `last_event_created` : un événement relivré tard porte une date ancienne.
 */
const DEDUCTION_REVERSAL_REPORT_DAYS = 8;

function deductionReversalReportedSince(now: Date): Date {
  return new Date(now.getTime() - DEDUCTION_REVERSAL_REPORT_DAYS * 86_400_000);
}

/** Pur : les achats à l'unité, sans accès réseau ni écriture. */
export function compareSaleUnlockPurchases({
  paidSessions,
  purchases,
  now = new Date(),
}: {
  paidSessions: SaleUnlockPaidSession[];
  /**
   * Achats des sessions de `paidSessions`, achats déduits puis remboursés ou perdus, et achats payés
   * après la suppression du compte.
   */
  purchases: SaleUnlockPurchaseRow[];
  now?: Date;
}): BillingDiscrepancy[] {
  const discrepancies: BillingDiscrepancy[] = [];
  const recordedSessions = new Set(
    purchases
      .filter((purchase) => RECORDED_PAYMENT_STATES.has(purchase.state))
      .flatMap((purchase) => (purchase.checkout_session_id ? [purchase.checkout_session_id] : [])),
  );
  for (const session of paidSessions) {
    if (recordedSessions.has(session.id)) continue;
    discrepancies.push({
      kind: "sale_unlock_paid_without_purchase",
      stripeSubscriptionId: null,
      stripeCheckoutSessionId: session.id,
      userId: session.userId,
      detail: `Session ${session.id} payée chez Stripe, aucun achat payé en base : le déblocage n'a pas été accordé (rejouer l'événement depuis Stripe).`,
    });
  }
  const reportedSince = deductionReversalReportedSince(now).getTime();
  for (const purchase of purchases) {
    if (purchase.paid_after_detachment && purchase.state === "paid") {
      discrepancies.push({
        kind: "sale_unlock_paid_after_account_deletion",
        stripeSubscriptionId: null,
        stripeCheckoutSessionId: purchase.checkout_session_id,
        userId: null,
        detail: `Achat ${purchase.id} payé après la suppression du compte : rien n'a été débloqué, paiement à rembourser dans Stripe.`,
      });
    }
    if (!purchase.deducted_checkout_session_id) continue;
    if (!DEDUCTION_REVERSAL_STATES.has(purchase.state)) continue;
    // Un achat de session récente remonte aussi par sa session : même fenêtre de signalement.
    if (!(Date.parse(purchase.updated_at) >= reportedSince)) continue;
    discrepancies.push({
      kind: "sale_unlock_deducted_then_refunded",
      stripeSubscriptionId: null,
      stripeCheckoutSessionId: purchase.checkout_session_id,
      userId: purchase.user_id,
      detail: `Achat ${purchase.id} déduit du premier mois (session ${purchase.deducted_checkout_session_id}) puis ${DEDUCTION_REVERSAL_STATES.get(purchase.state)}.`,
    });
  }
  return discrepancies;
}

/** Achat à l'unité que la base tient pour contesté : son accès est suspendu. */
type ContestedPurchase = Pick<SaleUnlockPurchaseRow, "id" | "user_id" | "checkout_session_id"> & {
  payment_intent_id: string;
};

/**
 * Achats contestés en base, les plus anciens d'abord. Un de plus que le plafond de relecture, pour que
 * le rapport se dise tronqué.
 */
async function readContestedPurchases(): Promise<ContestedPurchase[]> {
  return rowsOrThrow<ContestedPurchase>(
    await supabaseAdmin
      .from("sale_unlock_purchases")
      .select("id,user_id,checkout_session_id,payment_intent_id")
      .eq("state", OPEN_DISPUTE_STATE)
      .not("payment_intent_id", "is", null)
      .order("updated_at", { ascending: true })
      .limit(MAX_DISPUTE_READS + 1),
    "Contested sale unlock purchases",
  );
}

/**
 * Achats contestés en base dont toutes les contestations sont closes chez Stripe : la clôture n'est pas
 * arrivée. Le contrôle n'ouvre rien lui-même : l'événement renvoyé relit le paiement et décide
 * (`recordSaleUnlockDispute`), gagné comme perdu.
 */
function closedDisputeDiscrepancies(
  purchases: ContestedPurchase[],
  disputes: StripeDisputeReading,
): BillingDiscrepancy[] {
  return purchases
    .filter((purchase) => disputes.closed.has(purchase.payment_intent_id))
    .map((purchase) => ({
      kind: "sale_unlock_dispute_closed_unrecorded",
      stripeSubscriptionId: null,
      stripeCheckoutSessionId: purchase.checkout_session_id,
      userId: purchase.user_id,
      detail: `Achat ${purchase.id} contesté en base, contestation close chez Stripe (paiement ${purchase.payment_intent_id}) : renvoyer l'événement charge.dispute.closed.`,
    }));
}

/** Sessions d'achat lues : celles des 35 derniers jours (une session expire en 31 minutes). */
const SALE_UNLOCK_SESSION_WINDOW_SECONDS = 35 * 86_400;
/**
 * Une session payée depuis moins de 2 heures peut attendre son webhook : elle n'est pas encore un
 * écart. Une session vit 31 minutes au plus, son paiement est donc antérieur à sa création + 31 min.
 */
const SALE_UNLOCK_WEBHOOK_GRACE_SECONDS = 2 * 3_600;

async function listPaidSaleUnlockSessions(): Promise<{
  sessions: SaleUnlockPaidSession[];
  truncated: boolean;
}> {
  const stripe = getStripe();
  const now = Math.floor(Date.now() / 1000);
  const sessions: SaleUnlockPaidSession[] = [];
  let startingAfter: string | undefined;
  for (let page = 0; page < MAX_STRIPE_PAGES; page += 1) {
    const result = await stripe.checkout.sessions.list({
      status: "complete",
      created: {
        gte: now - SALE_UNLOCK_SESSION_WINDOW_SECONDS,
        lte: now - SALE_UNLOCK_WEBHOOK_GRACE_SECONDS,
      },
      limit: 100,
      ...(startingAfter ? { starting_after: startingAfter } : {}),
    });
    for (const session of result.data) {
      if (session.metadata?.purpose !== SALE_UNLOCK_PAYMENT_PURPOSE) continue;
      if (session.payment_status !== "paid") continue;
      sessions.push({ id: session.id, userId: session.metadata?.user_id || null });
    }
    startingAfter = result.data.at(-1)?.id;
    if (!result.has_more || !startingAfter) return { sessions, truncated: false };
  }
  return { sessions, truncated: true };
}

/**
 * Un remboursement échoué reste signalé 8 jours après son échec, comme une déduction inversée : la
 * base n'en garde pas de ligne, rien ne dit quand il a été traité.
 */
const FAILED_REFUND_REPORT_DAYS = 8;

/**
 * Remboursements échoués récemment, relus dans les événements de Stripe : le contrôle quotidien les
 * retrouve même si le webhook ne les reçoit pas. Une clé Stripe restreinte peut ne pas donner ce
 * droit : l'échec est lui-même un écart, sans quoi le passage suivant refermerait l'alerte ouverte par
 * le webhook, et les autres contrôles continuent. `failedRefundId` : remboursement reçu par le webhook.
 */
async function reconcileFailedRefunds(failedRefundId?: string): Promise<{
  discrepancies: BillingDiscrepancy[];
  truncated: boolean;
}> {
  const since = Math.floor(Date.now() / 1000) - FAILED_REFUND_REPORT_DAYS * 86_400;
  const refundIds = new Set(failedRefundId ? [failedRefundId] : []);
  const discrepancies = () => [...refundIds].map(failedRefundDiscrepancy);
  let startingAfter: string | undefined;
  try {
    for (let page = 0; page < MAX_STRIPE_PAGES; page += 1) {
      const result = await getStripe().events.list({
        type: "refund.failed",
        created: { gte: since },
        limit: 100,
        ...(startingAfter ? { starting_after: startingAfter } : {}),
      });
      for (const event of result.data) refundIds.add((event.data.object as Stripe.Refund).id);
      startingAfter = result.data.at(-1)?.id;
      if (!result.has_more || !startingAfter) {
        return { discrepancies: discrepancies(), truncated: false };
      }
    }
    return { discrepancies: discrepancies(), truncated: true };
  } catch (error) {
    console.warn(
      "[billing] reconciliation: Stripe failed refunds read failed",
      stripeErrorFields(error),
    );
    return {
      discrepancies: [
        ...discrepancies(),
        {
          kind: "stripe_failed_refunds_unread",
          stripeSubscriptionId: null,
          userId: null,
          detail:
            "Liste des remboursements échoués illisible chez Stripe : donner à la clé le droit de lecture des événements.",
        },
      ],
      truncated: false,
    };
  }
}

function failedRefundDiscrepancy(refundId: string): BillingDiscrepancy {
  return {
    kind: "stripe_refund_failed",
    stripeSubscriptionId: null,
    stripeRefundId: refundId,
    userId: null,
    detail: `Remboursement ${refundId} échoué : le client n'a pas reçu son argent, rembourser autrement.`,
  };
}

/** Droits de lecture que la lecture témoin vérifie, dans l'ordre où l'écart les nomme. */
const WITNESS_RIGHTS = ["PaymentIntents", "charges", "litiges"] as const;
type WitnessRight = (typeof WITNESS_RIGHTS)[number];

/**
 * Issue de la lecture témoin : les trois listes ont répondu ; au moins un droit refusé à la clé ; lecture en
 * échec pour une autre raison, sans refus : les droits ne sont pas tous vérifiés.
 */
type PaymentReadOutcome = "read" | "refused" | "failed";

/**
 * Lecture témoin : la clé Stripe a-t-elle le droit de lire les PaymentIntents, les charges et les litiges ?
 * Stripe juge le droit avant de chercher les données : une liste vide suffit à le prouver. Un refus est une
 * réponse 403 (`StripePermissionError`), ou une charge rendue par son seul identifiant. Toute autre erreur
 * (réseau, délai, 429, 5xx) ne dit rien des droits de la clé.
 */
async function readWitnessPayment(): Promise<{
  outcome: PaymentReadOutcome;
  discrepancies: BillingDiscrepancy[];
}> {
  const refused = new Set<WitnessRight>();
  let failed = false;
  const witness = async (right: WitnessRight, read: () => Promise<unknown>) => {
    try {
      await read();
    } catch (error) {
      const fields = stripeErrorFields(error);
      console.warn("[billing] reconciliation: Stripe payment read failed", { right, ...fields });
      if (fields.type === "StripePermissionError") refused.add(right);
      else failed = true;
    }
  };
  await Promise.all([
    witness("PaymentIntents", async () => {
      const { data } = await getStripe().paymentIntents.list(
        { limit: 1, expand: ["data.latest_charge"] },
        PAYMENT_READ_OPTIONS,
      );
      if (typeof data[0]?.latest_charge === "string") refused.add("charges");
    }),
    witness("charges", () => getStripe().charges.list({ limit: 1 }, PAYMENT_READ_OPTIONS)),
    witness("litiges", () => getStripe().disputes.list({ limit: 1 }, PAYMENT_READ_OPTIONS)),
  ]);
  if (refused.size === 0) return { outcome: failed ? "failed" : "read", discrepancies: [] };
  const missing = WITNESS_RIGHTS.filter((right) => refused.has(right)).join(", ");
  return {
    outcome: "refused",
    discrepancies: [
      {
        kind: "stripe_payment_read_refused",
        stripeSubscriptionId: null,
        userId: null,
        detail: `Lecture refusée par Stripe : donner à la clé le droit de lecture manquant (${missing}).`,
      },
    ],
  };
}

type ReadResult = { data: unknown[] | null; error: { message?: string } | null };

/**
 * Lève l'erreur d'une lecture par son seul message : l'objet PostgREST brut ferait recopier `details`
 * et `hint` (valeurs de lignes) dans le journal des tâches (`operationalErrorMessage`).
 */
function rowsOrThrow<Row>({ data, error }: ReadResult, what: string): Row[] {
  if (error) throw new Error(error.message || `${what} read failed.`);
  return (data ?? []) as Row[];
}

/** Identifiants passés par paquets de 100 à un filtre `in` (longueur de l'URL PostgREST). */
async function readInChunks<Row>(
  ids: string[],
  what: string,
  read: (chunk: string[]) => PromiseLike<ReadResult>,
): Promise<Row[]> {
  const rows: Row[] = [];
  for (let index = 0; index < ids.length; index += 100) {
    rows.push(...rowsOrThrow<Row>(await read(ids.slice(index, index + 100)), what));
  }
  return rows;
}

const SALE_UNLOCK_PURCHASE_COLUMNS =
  "id,user_id,checkout_session_id,state,deducted_checkout_session_id,paid_after_detachment,updated_at";

/**
 * Achats des sessions payées, achats déduits puis inversés depuis moins de 8 jours, et achats payés
 * après la suppression du compte, sans limite de date (client de service). Un achat présent dans
 * plusieurs lectures n'est gardé qu'une fois.
 */
async function readSaleUnlockPurchases(
  sessionIds: string[],
  now: Date,
): Promise<SaleUnlockPurchaseRow[]> {
  const bySession = await readInChunks<SaleUnlockPurchaseRow>(
    sessionIds,
    "Sale unlock purchases",
    (chunk) =>
      supabaseAdmin
        .from("sale_unlock_purchases")
        .select(SALE_UNLOCK_PURCHASE_COLUMNS)
        .in("checkout_session_id", chunk),
  );
  const reversed = rowsOrThrow<SaleUnlockPurchaseRow>(
    await supabaseAdmin
      .from("sale_unlock_purchases")
      .select(SALE_UNLOCK_PURCHASE_COLUMNS)
      .not("deducted_checkout_session_id", "is", null)
      .in("state", [...DEDUCTION_REVERSAL_STATES.keys()])
      .gte("updated_at", deductionReversalReportedSince(now).toISOString()),
    "Reversed sale unlock purchases",
  );
  const paidAfterDeletion = rowsOrThrow<SaleUnlockPurchaseRow>(
    await supabaseAdmin
      .from("sale_unlock_purchases")
      .select(SALE_UNLOCK_PURCHASE_COLUMNS)
      .eq("paid_after_detachment", true)
      .eq("state", "paid"),
    "Sale unlock purchases of deleted accounts",
  );
  return [
    ...new Map(
      [...bySession, ...reversed, ...paidAfterDeletion].map((row) => [row.id, row]),
    ).values(),
  ];
}

async function reconcileSaleUnlockPurchases(): Promise<{
  discrepancies: BillingDiscrepancy[];
  truncated: boolean;
}> {
  const now = new Date();
  const { sessions, truncated } = await listPaidSaleUnlockSessions();
  const purchases = await readSaleUnlockPurchases(
    sessions.map((session) => session.id),
    now,
  );
  return {
    discrepancies: compareSaleUnlockPurchases({ paidSessions: sessions, purchases, now }),
    truncated,
  };
}

/** Pages de 100 abonnements lues au plus : au-delà, le rapport le signale (`truncated`). */
const MAX_STRIPE_PAGES = 50;

async function listStripeSubscriptions(): Promise<{
  subscriptions: StripeSubscriptionView[];
  truncated: boolean;
}> {
  const stripe = getStripe();
  const subscriptions: StripeSubscriptionView[] = [];
  let startingAfter: string | undefined;
  for (let page = 0; page < MAX_STRIPE_PAGES; page += 1) {
    const result = await stripe.subscriptions.list({
      status: "all",
      limit: 100,
      ...(startingAfter ? { starting_after: startingAfter } : {}),
    });
    subscriptions.push(...result.data.map(stripeSubscriptionView));
    startingAfter = result.data.at(-1)?.id;
    if (!result.has_more || !startingAfter) return { subscriptions, truncated: false };
  }
  return { subscriptions, truncated: true };
}

/**
 * Écarts comptés dans le résumé de la tâche, sans ouvrir l'alerte. Une attribution depuis
 * l'administration ouvre l'accès sans Stripe. Des prélèvements suspendus pour un litige confirmé
 * ouvert chez Stripe sont l'état voulu pendant la contestation (`classifyByPaymentLifecycle`). Un
 * litige ouvert alors que Stripe prélève encore (`stripe_active_payment_disputed`) alerte.
 */
export const EXPECTED_BILLING_DISCREPANCY_KINDS: ReadonlySet<BillingDiscrepancyKind> = new Set([
  "manual_grant_override",
  "stripe_collection_paused_dispute_open",
]);

/** Écart du rapport, marqué attendu ou non par `EXPECTED_BILLING_DISCREPANCY_KINDS`. */
type ReconciledDiscrepancy = BillingDiscrepancy & { expected: boolean };

export type BillingReconciliationReport = {
  checkedAt: string;
  stripeSubscriptionCount: number;
  databaseRowCount: number;
  /**
   * Faux : les listes Stripe ont été lues en entier (abonnements, sessions d'achat, factures
   * ouvertes) et chaque litige à vérifier a été relu (plafond non atteint).
   */
  truncated: boolean;
  /** Relectures de litiges en échec chez Stripe : les suspensions concernées alertent. */
  disputeReadFailures: number;
  /** Lecture témoin des droits de la clé : seul `refused` est un écart. */
  paymentRead: PaymentReadOutcome;
  discrepancies: ReconciledDiscrepancy[];
};

export async function reconcileBillingReadOnly(
  authToken: string,
): Promise<BillingReconciliationReport> {
  await assertAdminAuth(authToken);
  return reconcileBillingNow();
}

/** Cycle de vie des paiements des comptes donnés, et d'eux seuls (client de service). */
function readPaymentLifecycle(userIds: string[]): Promise<PaymentLifecycleRow[]> {
  return readInChunks<PaymentLifecycleRow>(userIds, "Stripe payment lifecycle", (chunk) =>
    supabaseAdmin
      .from("stripe_payment_lifecycle")
      .select("user_id,payment_intent_id,state,last_event_created,stripe_subscription_id")
      .in("user_id", chunk),
  );
}

/** Parmi les comptes des abonnements impayés ou en pause, ceux qui ont une ligne (client de service). */
async function readDormantAccountIds(subscriptions: StripeSubscriptionView[]): Promise<string[]> {
  const userIds = subscriptions.flatMap((subscription) =>
    DORMANT_STRIPE_STATUSES.has(subscription.stripeStatus) && subscription.userId
      ? [subscription.userId]
      : [],
  );
  const rows = await readInChunks<Pick<SubscriptionRow, "user_id">>(
    [...new Set(userIds)],
    "Accounts of dormant subscriptions",
    (chunk) => supabaseAdmin.from("user_subscriptions").select("user_id").in("user_id", chunk),
  );
  return rows.map((row) => row.user_id);
}

/**
 * Le rapprochement sans contrôle d'accès : réservé à `runBillingReconciliationJob` et à
 * `reconcileBillingReadOnly`.
 */
async function reconcileBillingNow(failedRefundId?: string): Promise<BillingReconciliationReport> {
  const [
    stripeResult,
    rowsRead,
    saleUnlocks,
    openInvoices,
    failedRefunds,
    witnessPayment,
    undeliveredConfirmations,
    contestedPurchases,
  ] = await Promise.all([
    listStripeSubscriptions(),
    supabaseAdmin
      .from("user_subscriptions")
      .select(SUBSCRIPTION_ROW_COLUMNS)
      .not("stripe_subscription_id", "is", null),
    reconcileSaleUnlockPurchases(),
    listOpenInvoices(),
    reconcileFailedRefunds(failedRefundId),
    readWitnessPayment(),
    listOverdueConfirmations(new Date()),
    readContestedPurchases(),
  ]);
  const rows = rowsOrThrow<SubscriptionRow>(rowsRead, "Billing subscriptions");
  const subscriptionDiscrepancies = compareStripeWithDatabase({
    stripeSubscriptions: stripeResult.subscriptions,
    rows,
    dormantAccountIds: await readDormantAccountIds(stripeResult.subscriptions),
    acceptedPriceIds: analysisSubscriptionPriceIds(),
    currentPriceId: analysisPriceId() ?? null,
    listComplete: !stripeResult.truncated,
  });
  const lifecycle = await readPaymentLifecycle(paymentLifecycleUserIds(subscriptionDiscrepancies));
  const disputes = await readStripeDisputes([
    ...disputedPaymentIntentsToRead(subscriptionDiscrepancies, lifecycle),
    ...contestedPurchases.map((purchase) => purchase.payment_intent_id),
  ]);
  return {
    checkedAt: new Date().toISOString(),
    stripeSubscriptionCount: stripeResult.subscriptions.length,
    databaseRowCount: rows.length,
    truncated:
      stripeResult.truncated ||
      saleUnlocks.truncated ||
      openInvoices.truncated ||
      failedRefunds.truncated ||
      disputes.truncated,
    disputeReadFailures: disputes.failures,
    paymentRead: witnessPayment.outcome,
    discrepancies: [
      // En tête : l'échantillon de l'alerte est limité, et leur identifiant n'est gardé nulle part en base.
      ...failedRefunds.discrepancies,
      ...classifyByPaymentLifecycle({
        discrepancies: subscriptionDiscrepancies,
        rows,
        lifecycle,
        disputes: disputes.reading,
      }),
      ...compareOpenInvoices({
        invoices: openInvoices.invoices,
        stripeSubscriptions: stripeResult.subscriptions,
        listComplete: !stripeResult.truncated,
      }),
      ...saleUnlocks.discrepancies,
      ...closedDisputeDiscrepancies(contestedPurchases, disputes.reading),
      ...witnessPayment.discrepancies,
      ...undeliveredConfirmations.map(
        ({ checkoutSessionId, userId }): BillingDiscrepancy => ({
          kind: "commercial_confirmation_undelivered",
          stripeSubscriptionId: null,
          stripeCheckoutSessionId: checkoutSessionId,
          userId,
          detail: "Commande payée sans email de confirmation envoyé avec certitude.",
        }),
      ),
    ].map((discrepancy) => ({
      ...discrepancy,
      expected: EXPECTED_BILLING_DISCREPANCY_KINDS.has(discrepancy.kind),
    })),
  };
}

/**
 * Écarts nommés dans l'alerte, sous sa clé réservée aux identifiants (`OPERATIONAL_ALERT_IDENTIFIERS_KEY`) : lus en
 * base tant que l'alerte est ouverte, jamais notifiés, effacés à sa résolution (ou 90 jours après le dernier passage
 * si le contrôle ne tourne plus). Le rapport de la tâche (journal des exécutions) ne porte
 * que des nombres et des états, jamais d'identifiant.
 */
const ALERT_SAMPLE_SIZE = 10;

/**
 * Membres de l'alerte, un par écart : un membre nouveau sur une alerte ouverte et déjà notifiée envoie
 * une aggravation (`escalated`). Une empreinte remplace l'identifiant de l'écart : les membres sont hors de la clé
 * réservée aux identifiants, gardés jusqu'à la résolution. Le nombre de membres d'un appel est borné par la
 * base (`sync_billing_reconciliation_alert`).
 */
export function billingReconciliationAlertMembers(discrepancies: BillingDiscrepancy[]): string[] {
  const members = discrepancies.map((discrepancy) => {
    // Sans aucun identifiant, l'écart compte encore : un membre par type.
    const identifier =
      discrepancy.stripeRefundId ??
      discrepancy.stripeCheckoutSessionId ??
      discrepancy.stripeSubscriptionId ??
      discrepancy.userId ??
      "";
    const fingerprint = createHash("sha256").update(identifier).digest("hex").slice(0, 12);
    return `${discrepancy.kind}:${fingerprint}`;
  });
  return [...new Set(members)].sort();
}

/**
 * Le rapprochement tourne-t-il : clé secrète Stripe posée. Sans Price de l'offre, chaque abonnement
 * vivant sort en `unknown_price` au lieu de faire taire le contrôle.
 */
export function billingReconciliationConfigured(
  env: Pick<NodeJS.ProcessEnv, string> = process.env,
): boolean {
  return Boolean(serverEnv(env).stripe.secretKey);
}

function countByKind(discrepancies: BillingDiscrepancy[]): Record<string, number> {
  const kinds: Record<string, number> = {};
  for (const discrepancy of discrepancies) {
    kinds[discrepancy.kind] = (kinds[discrepancy.kind] ?? 0) + 1;
  }
  return kinds;
}

/**
 * Rapprochement quotidien (n° 48), lancé par `/api/cron/billing-reconciliation` sous
 * `runMonitoredCron`. Lecture seule côté Stripe et côté abonnements : il ne corrige rien. Un écart
 * non attendu ouvre (ou maintient) une alerte opérationnelle, livrée par le canal d'alerte existant
 * à la prochaine passe de `operational-health` ; un nouvel écart non attendu sur l'alerte ouverte la
 * renotifie (membres de l'alerte). Les écarts attendus sont seulement comptés dans le résumé.
 * La base ne referme l'alerte qu'au deuxième rapprochement sans écart, au moins deux heures
 * après le premier : la tâche étant quotidienne, environ un jour après la correction. Sans clé
 * Stripe, la tâche ne fait rien et n'alerte pas.
 *
 * Le webhook la relance aussi dès qu'un remboursement échoue (`failedRefundId`), pour ne pas attendre
 * le contrôle du lendemain. Tout le rapprochement est refait : l'alerte décrit toujours l'ensemble des
 * écarts, et une relivraison donne le même membre, donc aucune notification de plus.
 */
export async function runBillingReconciliationJob({
  failedRefundId,
}: { failedRefundId?: string } = {}): Promise<Record<string, unknown>> {
  if (!billingReconciliationConfigured()) return { skipped: "stripe_not_configured" };
  const report = await reconcileBillingNow(failedRefundId);
  // À chaque passage, quelle que soit l'issue : `read` et `failed` n'ouvrent aucun écart.
  console.info("[billing] reconciliation: Stripe payment read", { outcome: report.paymentRead });
  const expected = report.discrepancies.filter((discrepancy) => discrepancy.expected);
  const unexpected = report.discrepancies.filter((discrepancy) => !discrepancy.expected);
  const kinds = countByKind(unexpected);
  const active = unexpected.length > 0;
  const { error } = await supabaseAdmin.rpc("sync_billing_reconciliation_alert", {
    p_active: active,
    p_members: billingReconciliationAlertMembers(unexpected),
    p_details: {
      checked_at: report.checkedAt,
      discrepancy_count: unexpected.length,
      kinds,
      truncated: report.truncated,
      stripe_subscription_count: report.stripeSubscriptionCount,
      database_row_count: report.databaseRowCount,
      // Identifiants d'objets Stripe et de compte seulement : ni email ni nom.
      [OPERATIONAL_ALERT_IDENTIFIERS_KEY]: unexpected
        .slice(0, ALERT_SAMPLE_SIZE)
        .map((discrepancy) => ({
          kind: discrepancy.kind,
          subscription: discrepancy.stripeSubscriptionId,
          ...(discrepancy.stripeCheckoutSessionId
            ? { session: discrepancy.stripeCheckoutSessionId }
            : {}),
          ...(discrepancy.stripeRefundId ? { refund: discrepancy.stripeRefundId } : {}),
          user: discrepancy.userId,
        })),
    },
  });
  // Un écart que l'alerte ne peut pas porter ne doit pas rester silencieux : la tâche échoue.
  if (error) {
    throw new Error(error.message || "Alerte de rapprochement Stripe impossible à écrire.");
  }
  return {
    stripeSubscriptionCount: report.stripeSubscriptionCount,
    databaseRowCount: report.databaseRowCount,
    truncated: report.truncated,
    disputeReadFailures: report.disputeReadFailures,
    paymentRead: report.paymentRead,
    discrepancyCount: unexpected.length,
    kinds,
    // Écarts attendus, par type : des nombres seulement.
    expectedKinds: countByKind(expected),
    alert: active ? "open" : "clear",
  };
}

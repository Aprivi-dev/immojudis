import "server-only";
import { createHash } from "node:crypto";
import { assertAdminAuth } from "@/lib/admin-auth.server";
import type Stripe from "stripe";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import type { Database } from "@/integrations/supabase/types";
import { ANALYSIS_RECURRING_PRICE_CENTS } from "@/lib/analysis-offer";
import { analysisPriceId } from "@/lib/analysis-checkout-readiness";
import {
  analysisSubscriptionPriceIds,
  getStripe,
  stripeAccessPeriodEndIso,
  stripeSubscriptionPlanStatus,
} from "@/lib/billing";
import type { BillingDiscrepancy, BillingDiscrepancyKind } from "@/lib/billing-discrepancy";
import { SALE_UNLOCK_PAYMENT_PURPOSE } from "@/lib/billing-sale-unlock";
import { serverEnv } from "@/lib/env";
import { asRecordOrNull } from "@/lib/guards";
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
 * Achats à l'unité : une session `sale_unlock` payée chez Stripe sans achat payé en base, et un
 * achat déduit d'un premier mois d'abonnement puis remboursé, contesté ou perdu en litige : le
 * client aurait la déduction et le remboursement.
 */
export type SubscriptionRow = Pick<
  Database["public"]["Tables"]["user_subscriptions"]["Row"],
  | "user_id"
  | "plan_code"
  | "status"
  | "current_period_end"
  | "stripe_customer_id"
  | "stripe_subscription_id"
  | "stripe_event_created"
> & {
  /** `metadata->manual_grant` : dernière attribution depuis l'administration. */
  manual_grant: unknown;
  /** `metadata->>synced_at` : dernière synchronisation de la ligne par le webhook. */
  synced_at: string | null;
};

/** Colonnes de `user_subscriptions` lues : deux clés de `metadata` seulement. */
const SUBSCRIPTION_ROW_COLUMNS =
  "user_id,plan_code,status,current_period_end,stripe_customer_id,stripe_subscription_id,stripe_event_created,manual_grant:metadata->manual_grant,synced_at:metadata->>synced_at";

export type StripeSubscriptionView = {
  id: string;
  customerId: string | null;
  userId: string | null;
  stripeStatus: string;
  /** État converti comme le webhook le fait (`stripeSubscriptionPlanStatus`). */
  planStatus: string;
  /** Encaissement suspendu chez Stripe (`pause_collection`), déjà compté dans `planStatus`. */
  collectionPaused: boolean;
  currentPeriodEnd: string | null;
  priceId: string | null;
  /** Montant unitaire du Price en centimes (`null` : inconnu ou tarification à paliers). */
  priceAmountCents?: number | null;
  /** Fin d'un abonnement terminé chez Stripe (`ended_at`, sinon `canceled_at`), ISO. */
  endedAt?: string | null;
};

/** Statuts Stripe d'un abonnement vivant, examiné par le rapprochement. */
const ACCESS_STRIPE_STATUSES = new Set(["trialing", "active", "past_due"]);
/** États convertis (`planStatus`) qui ouvrent l'accès. */
const ACCESS_PLAN_STATUSES = new Set(["trialing", "active", "past_due"]);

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
 * grâce pour un impayé, fin de l'abonnement sinon. `null` quand Stripe ne le dit pas.
 */
function stripeAccessEndedAt(view: StripeSubscriptionView): number | null {
  const end =
    view.stripeStatus === "past_due" ? pastDueGraceEnd(view.currentPeriodEnd) : view.endedAt;
  const time = end ? Date.parse(end) : NaN;
  return Number.isFinite(time) ? time : null;
}

function sameInstant(left: unknown, right: unknown): boolean {
  if (left == null || right == null) return left == null && right == null;
  if (typeof left !== "string" || typeof right !== "string") return false;
  return Date.parse(left) === Date.parse(right);
}

/**
 * Moment de l'attribution manuelle de la ligne si elle est encore en vigueur, sinon `null`.
 * L'administration garde les identifiants Stripe et écrit `metadata.manual_grant`
 * (`manualSubscriptionPayload`) ; le webhook fusionne ensuite les métadonnées et pose
 * `metadata.synced_at` sans retirer `manual_grant`. Elle est en vigueur si elle suit la dernière
 * synchronisation et si la ligne porte encore le plan, l'état et la fin de période qu'elle a écrits.
 */
function manualGrantInEffectSince(row: SubscriptionRow): number | null {
  const grant = asRecordOrNull(row.manual_grant);
  if (!grant || typeof grant.granted_at !== "string") return null;
  const grantedAt = Date.parse(grant.granted_at);
  if (!Number.isFinite(grantedAt)) return null;
  if (row.synced_at != null && !(grantedAt > Date.parse(row.synced_at))) return null;
  const sameGrant =
    grant.plan_code === row.plan_code &&
    grant.status === row.status &&
    sameInstant(grant.current_period_end, row.current_period_end);
  return sameGrant ? grantedAt : null;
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
  return {
    id: subscription.id,
    customerId: typeof customer === "string" ? customer : (customer?.id ?? null),
    userId: subscription.metadata?.user_id || null,
    stripeStatus: subscription.status,
    planStatus,
    collectionPaused: subscription.pause_collection != null,
    currentPeriodEnd: stripeAccessPeriodEndIso(subscription, planStatus),
    priceId: subscription.items.data[0]?.price?.id ?? null,
    priceAmountCents: subscription.items.data[0]?.price?.unit_amount ?? null,
    endedAt: endedUnix ? new Date(endedUnix * 1000).toISOString() : null,
  };
}

/** Pur : compare les deux côtés, sans accès réseau ni écriture. */
export function compareStripeWithDatabase({
  stripeSubscriptions,
  rows,
  acceptedPriceIds,
  currentPriceId = null,
  listComplete = true,
  now = new Date(),
}: {
  stripeSubscriptions: StripeSubscriptionView[];
  rows: SubscriptionRow[];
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

  for (const subscription of stripeSubscriptions) {
    if (!ACCESS_STRIPE_STATUSES.has(subscription.stripeStatus)) continue;
    const row = rowsBySubscription.get(subscription.id);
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
      const sameCustomer = subscription.customerId
        ? rowsByCustomer.get(subscription.customerId)
        : undefined;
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
export type PaymentLifecycleRow = { user_id: string; state: string; last_event_created: number };

/**
 * États d'un paiement inversé qui interdisent de rouvrir l'accès. Règle reprise de
 * `public.apply_stripe_subscription_state` (migration `20261021100000_stripe_superseded_subscription.sql`) :
 * un état d'abonnement qui ouvre l'accès est refusé (`payment_reversed`) quand un paiement du compte
 * est `refunded` ou `dispute_lost` avec `last_event_created >= coalesce(stripe_event_created, 0)`
 * de la ligne. Un test compare cette règle à la migration.
 */
export const REVERSED_PAYMENT_STATES: ReadonlySet<string> = new Set(["refunded", "dispute_lost"]);

/**
 * Litige ouvert : au moins un paiement du compte dans cet état. Même règle que
 * `userHasOpenPaymentDispute` (`billing-dispute-collection.ts`), qui garde la ligne en pause ; un
 * test les compare.
 */
export const OPEN_DISPUTE_STATE = "disputed";

/**
 * Un litige ouvert n'est un écart attendu que si son dernier événement a moins de 90 jours. La durée
 * réelle d'un litige chez Stripe n'est pas vérifiée ici : la borne est une précaution. Au-delà, un
 * événement de clôture perdu laisserait le client prélevé sans accès ; mieux vaut une alerte de trop.
 */
const OPEN_DISPUTE_EXPECTED_DAYS = 90;

/** Client prélevé sans accès : le cycle de vie de ses paiements explique peut-être l'écart. */
function chargedWithoutAccessUserId(discrepancy: BillingDiscrepancy): string | null {
  return discrepancy.kind === "stripe_access_database_closed" ? discrepancy.userId : null;
}

function paymentLifecycleUserIds(discrepancies: BillingDiscrepancy[]): string[] {
  return [
    ...new Set(
      discrepancies.flatMap((discrepancy) => chargedWithoutAccessUserId(discrepancy) ?? []),
    ),
  ];
}

/**
 * Pur : précise les écarts « prélevé sans accès » que la base a voulus. Après un remboursement ou un
 * litige perdu plus récent que le dernier état d'abonnement appliqué, la base a coupé l'accès et
 * refuse de le rouvrir : il faut résilier chez Stripe, pas rétablir l'accès. Pendant un litige
 * ouvert, l'encaissement est suspendu chez Stripe, et un abonnement suspendu ne compte pas comme
 * prélevé sans accès : un litige ouvert récent qui ressort ici est une suspension manquée (pose
 * échouée, ligne sans abonnement Stripe à l'ouverture, suspension levée à la main), où Stripe
 * prélève encore. Il reste classé attendu pour l'instant ; un lot suivant en fera une alerte.
 */
export function classifyPaymentReversals({
  discrepancies,
  rows,
  lifecycle,
  now = new Date(),
}: {
  discrepancies: BillingDiscrepancy[];
  rows: Pick<SubscriptionRow, "user_id" | "status" | "stripe_event_created">[];
  lifecycle: PaymentLifecycleRow[];
  now?: Date;
}): BillingDiscrepancy[] {
  const rowsByUser = new Map(rows.map((row) => [row.user_id, row]));
  const recentDisputeSince = (now.getTime() - OPEN_DISPUTE_EXPECTED_DAYS * 86_400_000) / 1000;
  return discrepancies.map((discrepancy) => {
    const userId = chargedWithoutAccessUserId(discrepancy);
    if (!userId) return discrepancy;
    const row = rowsByUser.get(userId);
    const subscriptionEventCreated = row?.stripe_event_created ?? 0;
    const payments = lifecycle.filter((payment) => payment.user_id === userId);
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
    const disputes = payments.filter((payment) => payment.state === OPEN_DISPUTE_STATE);
    if (disputes.length === 0) return discrepancy;
    if (row?.status !== "paused") {
      return explained(
        discrepancy.kind,
        "Litige ouvert, mais la ligne n'est pas en pause : fermée pour une autre raison.",
      );
    }
    if (!disputes.some((payment) => payment.last_event_created > recentDisputeSince)) {
      return explained(
        discrepancy.kind,
        `Litige ouvert depuis plus de ${OPEN_DISPUTE_EXPECTED_DAYS} jours : vérifier sa clôture dans Stripe.`,
      );
    }
    return explained(
      "stripe_active_payment_disputed",
      "Litige ouvert sur un paiement : accès suspendu jusqu'à sa clôture.",
    );
  });
}

/** Session Checkout d'achat à l'unité payée chez Stripe. */
export type SaleUnlockPaidSession = { id: string; userId: string | null };

/** Ligne de `sale_unlock_purchases` lue par le rapprochement. */
export type SaleUnlockPurchaseRow = {
  id: string;
  user_id: string;
  checkout_session_id: string | null;
  state: string;
  deducted_checkout_session_id: string | null;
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
  /** Achats des sessions de `paidSessions`, et achats déduits puis remboursés ou perdus. */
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
  "id,user_id,checkout_session_id,state,deducted_checkout_session_id,updated_at";

/**
 * Achats des sessions payées, et achats déduits puis inversés depuis moins de 8 jours (client de
 * service). Un achat présent dans les deux lectures n'est gardé qu'une fois.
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
  return [...new Map([...bySession, ...reversed].map((row) => [row.id, row])).values()];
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
 * l'administration ouvre l'accès sans Stripe. Un litige récent alors que Stripe prélève encore est une
 * suspension des prélèvements manquée (`classifyPaymentReversals`) : encore attendu ici, un lot
 * suivant en fera une alerte.
 */
export const EXPECTED_BILLING_DISCREPANCY_KINDS: ReadonlySet<BillingDiscrepancyKind> = new Set([
  "manual_grant_override",
  "stripe_active_payment_disputed",
]);

/** Écart du rapport, marqué attendu ou non par `EXPECTED_BILLING_DISCREPANCY_KINDS`. */
export type ReconciledDiscrepancy = BillingDiscrepancy & { expected: boolean };

export type BillingReconciliationReport = {
  checkedAt: string;
  stripeSubscriptionCount: number;
  databaseRowCount: number;
  /** Faux : la liste Stripe a été lue en entier. */
  truncated: boolean;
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
      .select("user_id,state,last_event_created")
      .in("user_id", chunk),
  );
}

/** Le rapprochement sans contrôle d'accès : réservé à la tâche planifiée et à `reconcileBillingReadOnly`. */
async function reconcileBillingNow(): Promise<BillingReconciliationReport> {
  const [stripeResult, rowsRead, saleUnlocks] = await Promise.all([
    listStripeSubscriptions(),
    supabaseAdmin
      .from("user_subscriptions")
      .select(SUBSCRIPTION_ROW_COLUMNS)
      .not("stripe_subscription_id", "is", null),
    reconcileSaleUnlockPurchases(),
  ]);
  const rows = rowsOrThrow<SubscriptionRow>(rowsRead, "Billing subscriptions");
  const subscriptionDiscrepancies = compareStripeWithDatabase({
    stripeSubscriptions: stripeResult.subscriptions,
    rows,
    acceptedPriceIds: analysisSubscriptionPriceIds(),
    currentPriceId: analysisPriceId() ?? null,
    listComplete: !stripeResult.truncated,
  });
  const lifecycle = await readPaymentLifecycle(paymentLifecycleUserIds(subscriptionDiscrepancies));
  return {
    checkedAt: new Date().toISOString(),
    stripeSubscriptionCount: stripeResult.subscriptions.length,
    databaseRowCount: rows.length,
    truncated: stripeResult.truncated || saleUnlocks.truncated,
    discrepancies: [
      ...classifyPaymentReversals({ discrepancies: subscriptionDiscrepancies, rows, lifecycle }),
      ...saleUnlocks.discrepancies,
    ].map((discrepancy) => ({
      ...discrepancy,
      expected: EXPECTED_BILLING_DISCREPANCY_KINDS.has(discrepancy.kind),
    })),
  };
}

/**
 * Écarts nommés dans l'alerte, sous sa clé réservée aux identifiants (`OPERATIONAL_ALERT_IDENTIFIERS_KEY`) : lus en
 * base tant que l'alerte est ouverte, jamais notifiés, effacés à sa résolution (ou 90 jours après le dernier passage
 * si le contrôle ne tourne plus). Le rapport de la tâche (journal des exécutions) ne porte que des nombres.
 */
const ALERT_SAMPLE_SIZE = 10;

/**
 * Membres de l'alerte, un par écart : un membre nouveau sur une alerte ouverte et déjà notifiée envoie
 * « Incident aggravé ». Une empreinte remplace l'identifiant de l'écart : les membres sont hors de la clé
 * réservée aux identifiants, gardés jusqu'à la résolution. Le nombre de membres d'un appel est borné par la
 * base (`sync_billing_reconciliation_alert`).
 */
export function billingReconciliationAlertMembers(discrepancies: BillingDiscrepancy[]): string[] {
  const members = discrepancies.map((discrepancy) => {
    // Sans aucun identifiant, l'écart compte encore : un membre par type.
    const identifier =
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
 */
export async function runBillingReconciliationJob(): Promise<Record<string, unknown>> {
  if (!billingReconciliationConfigured()) return { skipped: "stripe_not_configured" };
  const report = await reconcileBillingNow();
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
      // Identifiants d'abonnement Stripe et de compte seulement : ni email ni nom.
      [OPERATIONAL_ALERT_IDENTIFIERS_KEY]: unexpected
        .slice(0, ALERT_SAMPLE_SIZE)
        .map((discrepancy) => ({
          kind: discrepancy.kind,
          subscription: discrepancy.stripeSubscriptionId,
          ...(discrepancy.stripeCheckoutSessionId
            ? { session: discrepancy.stripeCheckoutSessionId }
            : {}),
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
    discrepancyCount: unexpected.length,
    kinds,
    // Écarts attendus, par type : des nombres seulement.
    expectedKinds: countByKind(expected),
    alert: active ? "open" : "clear",
  };
}

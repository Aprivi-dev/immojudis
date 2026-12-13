import "server-only";
import { z } from "zod";
import { assertAdminAuth } from "@/lib/admin-auth.server";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { maskLinkedCounts, type LinkedGroup, type MaskedCount } from "@/lib/pilotage-masking";

/**
 * Carte « Paiements et accès payants » de la page admin « Pilotage » (audit n° 68, P1), lue par
 * `admin_pilotage_billing` (migration 20261221100000) : achats à l'unité, déblocages par source et flux
 * d'abonnements sur 7 et 30 jours, abonnements Analyse à l'instant. Tous les comptes sauf les
 * administrateurs ; des nombres seulement, aucun montant (les euros restent dans Stripe).
 *
 * La base renvoie des nombres exacts au client de service. Avant de répondre, le serveur masque toute
 * valeur de 0 à 4 et celles qui permettraient de la retrouver par différence (`maskLinkedCounts`), pour
 * chaque fenêtre séparément : la route ne transmet jamais ces valeurs. Une lecture en échec remonte ; la
 * route répond alors `unavailableBillingPilotage()`, tout « non mesuré », jamais zéro.
 */
export type BillingCount = MaskedCount | null;

const WINDOW_KEYS = [
  "purchasesStarted",
  "purchasesPaid",
  "purchasesPaidUnlocked",
  "purchasesPaidCredit",
  "purchasesRefunded",
  "purchasesDisputed",
  "purchasesDisputeLost",
  "unlocksFree",
  "unlocksPurchase",
  "unlocksCredit",
  "subscriptionsStarted",
  "subscriptionsEnded",
] as const;
type WindowKey = (typeof WINDOW_KEYS)[number];

const SUBSCRIPTION_KEYS = [
  "active",
  "cancelScheduled",
  "pastDue",
  "paused",
  "trialing",
  "manualGrants",
] as const;
type SubscriptionKey = (typeof SUBSCRIPTION_KEYS)[number];

export type BillingWindow = { days: 7 | 30 } & Record<WindowKey, BillingCount>;
export type BillingSubscriptions = Record<SubscriptionKey, BillingCount>;
export type AdminBillingPilotage = {
  windows: BillingWindow[];
  subscriptions: BillingSubscriptions;
};

/**
 * Les valeurs liées d'une fenêtre :
 * - les achats payés sont ceux qui ont débloqué leur vente plus ceux devenus crédit ;
 * - la ligne « Déblocages gratuits ou par crédit » du tableau (événements `sale_unlocked`, renvoyés
 *   exacts par `admin_pilotage_summary`) compte les mêmes déblocages que gratuits plus par crédit ;
 * - les paiements démarrés contiennent, à quelques heures près, les achats payés, remboursés, contestés
 *   ou au litige perdu, et les paiements abandonnés, non renvoyés.
 */
export const BILLING_WINDOW_GROUPS: readonly LinkedGroup<WindowKey>[] = [
  { total: "purchasesPaid", parts: ["purchasesPaidUnlocked", "purchasesPaidCredit"], exact: true },
  { total: null, parts: ["unlocksFree", "unlocksCredit"], exact: true },
  {
    total: "purchasesStarted",
    parts: ["purchasesPaid", "purchasesRefunded", "purchasesDisputed", "purchasesDisputeLost"],
    exact: false,
  },
];

/** Les abonnements à résiliation programmée sont des abonnements actifs. */
export const BILLING_SUBSCRIPTION_GROUPS: readonly LinkedGroup<SubscriptionKey>[] = [
  { total: "active", parts: ["cancelScheduled"], exact: false },
];

const count = z.number().int().nonnegative();
const windowSchema = z.object({
  days: z.union([z.literal(7), z.literal(30)]),
  purchases_started: count,
  purchases_paid: count,
  purchases_paid_unlocked: count,
  purchases_paid_credit: count,
  purchases_refunded: count,
  purchases_disputed: count,
  purchases_dispute_lost: count,
  unlocks_free: count,
  unlocks_purchase: count,
  unlocks_credit: count,
  subscriptions_started: count,
  subscriptions_ended: count,
});
const billingSchema = z.object({
  windows: z.array(windowSchema),
  subscriptions: z.object({
    active: count,
    cancel_scheduled: count,
    past_due: count,
    paused: count,
    trialing: count,
    manual_grants: count,
  }),
});

const WINDOW_DAYS = [7, 30] as const;

/** Réponse quand rien n'a pu être mesuré : tout vaut « non mesuré », jamais zéro. */
export function unavailableBillingPilotage(): AdminBillingPilotage {
  const unmeasured = <K extends string>(keys: readonly K[]) =>
    Object.fromEntries(keys.map((key) => [key, null])) as Record<K, null>;
  return {
    windows: WINDOW_DAYS.map((days) => ({ days, ...unmeasured(WINDOW_KEYS) })),
    subscriptions: unmeasured(SUBSCRIPTION_KEYS),
  };
}

/**
 * Lit et masque la réponse JSON de `admin_pilotage_billing`. Une réponse incomplète (une fenêtre ou un
 * compteur absent) est rejetée : la carte vaut alors « non mesuré » en entier.
 */
export function parseBillingPilotage(raw: unknown): AdminBillingPilotage {
  const billing = billingSchema.parse(raw);
  return {
    windows: WINDOW_DAYS.map((days) => {
      const entry = billing.windows.find((window) => window.days === days);
      if (!entry) throw new Error(`admin_pilotage_billing: ${days}-day window missing`);
      const counts: Record<WindowKey, number> = {
        purchasesStarted: entry.purchases_started,
        purchasesPaid: entry.purchases_paid,
        purchasesPaidUnlocked: entry.purchases_paid_unlocked,
        purchasesPaidCredit: entry.purchases_paid_credit,
        purchasesRefunded: entry.purchases_refunded,
        purchasesDisputed: entry.purchases_disputed,
        purchasesDisputeLost: entry.purchases_dispute_lost,
        unlocksFree: entry.unlocks_free,
        unlocksPurchase: entry.unlocks_purchase,
        unlocksCredit: entry.unlocks_credit,
        subscriptionsStarted: entry.subscriptions_started,
        subscriptionsEnded: entry.subscriptions_ended,
      };
      return { days, ...maskLinkedCounts(counts, BILLING_WINDOW_GROUPS) };
    }),
    subscriptions: maskLinkedCounts(
      {
        active: billing.subscriptions.active,
        cancelScheduled: billing.subscriptions.cancel_scheduled,
        pastDue: billing.subscriptions.past_due,
        paused: billing.subscriptions.paused,
        trialing: billing.subscriptions.trialing,
        manualGrants: billing.subscriptions.manual_grants,
      },
      BILLING_SUBSCRIPTION_GROUPS,
    ),
  };
}

/** Comme `getAdminActivation` : jeton et rôle administrateur vérifiés, puis lecture avec le client de service. */
export async function getAdminBillingPilotage(
  authToken: string,
  now = new Date(),
): Promise<AdminBillingPilotage> {
  await assertAdminAuth(authToken);

  const { data, error } = await supabaseAdmin.rpc("admin_pilotage_billing", {
    p_now: now.toISOString(),
  });
  if (error) throw error;
  return parseBillingPilotage(data);
}

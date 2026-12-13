import "server-only";
import { z } from "zod";
import { assertAdminAuth } from "@/lib/admin-auth.server";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { maskLinkedCounts, type LinkedGroup, type MaskedCount } from "@/lib/pilotage-masking";

/**
 * Carte « Paiements et accès payants » de la page admin « Pilotage » (audit n° 68, P1), lue par
 * `admin_pilotage_billing` (migration 20261221100000) : achats à l'unité, déblocages gratuits et par
 * crédit, nouveaux abonnements et demandes de résiliation sur 7 et 30 jours, abonnements Analyse à
 * l'instant. Tous les comptes sauf les
 * administrateurs ; des nombres seulement, aucun montant (les euros restent dans Stripe).
 *
 * La base renvoie des nombres exacts au client de service. Avant de répondre, le serveur masque toute
 * valeur de 0 à 4 et celles qui permettraient de retrouver un nombre de 1 à 4 par différence
 * (`maskLinkedCounts`), pour chaque fenêtre et pour les abonnements séparément : la route ne transmet
 * jamais ces valeurs. Une lecture en échec remonte ; la
 * route répond alors `unavailableBillingPilotage()`, tout « non mesuré », jamais zéro.
 */
export type BillingCount = MaskedCount | null;

/** Les compteurs d'une fenêtre : nom côté site, colonne de la réponse SQL. */
const WINDOW_COUNTS = {
  purchasesStarted: "purchases_started",
  purchasesPaid: "purchases_paid",
  purchasesPaidUnlocked: "purchases_paid_unlocked",
  purchasesPaidCredit: "purchases_paid_credit",
  purchasesRefunded: "purchases_refunded",
  purchasesDisputed: "purchases_disputed",
  purchasesDisputeLost: "purchases_dispute_lost",
  unlocksFree: "unlocks_free",
  unlocksCredit: "unlocks_credit",
  subscriptionsStarted: "subscriptions_started",
  cancellationsRequested: "cancellations_requested",
} as const;
type WindowKey = keyof typeof WINDOW_COUNTS;

/** Les abonnements Analyse à l'instant : nom côté site, colonne de la réponse SQL. */
const SUBSCRIPTION_COUNTS = {
  active: "active",
  cancelScheduled: "cancel_scheduled",
  pastDue: "past_due",
  paused: "paused",
  trialing: "trialing",
  manualGrants: "manual_grants",
} as const;
type SubscriptionKey = keyof typeof SUBSCRIPTION_COUNTS;

const WINDOW_DAYS = [7, 30] as const;

export type BillingWindow = { days: (typeof WINDOW_DAYS)[number] } & Record<
  WindowKey,
  BillingCount
>;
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
 * Les déblocages achetés ne sont pas lus : ils valent à peu près les payés en vente débloquée plus les
 * litiges en cours, un lien de plus qui redonnerait les crédits par différence.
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

/**
 * Les abonnements à résiliation programmée sont des abonnements actifs ; le reste (actifs sans
 * résiliation programmée) n'est pas renvoyé.
 */
export const BILLING_SUBSCRIPTION_GROUPS: readonly LinkedGroup<SubscriptionKey>[] = [
  { total: "active", parts: ["cancelScheduled"], exact: false },
];

type Columns = Record<string, string>;

/** Un entier positif ou nul exigé pour chaque colonne : un compteur absent rejette la réponse. */
function countsSchema<F extends Columns>(fields: F) {
  const count = z.number().int().nonnegative();
  return z.object(
    Object.fromEntries(Object.values(fields).map((column) => [column, count])) as {
      [C in F[keyof F]]: typeof count;
    },
  );
}

function readCounts<F extends Columns>(
  fields: F,
  row: Record<F[keyof F], number>,
): Record<keyof F, number> {
  return Object.fromEntries(
    Object.entries(fields).map(([key, column]) => [key, row[column as F[keyof F]]]),
  ) as Record<keyof F, number>;
}

function unmeasured<F extends Columns>(fields: F): Record<keyof F, null> {
  return Object.fromEntries(Object.keys(fields).map((key) => [key, null])) as Record<keyof F, null>;
}

const windowSchema = (days: (typeof WINDOW_DAYS)[number]) =>
  countsSchema(WINDOW_COUNTS).extend({ days: z.literal(days) });
const billingSchema = z.object({
  windows: z.tuple([windowSchema(WINDOW_DAYS[0]), windowSchema(WINDOW_DAYS[1])]),
  subscriptions: countsSchema(SUBSCRIPTION_COUNTS),
});

/** Réponse quand rien n'a pu être mesuré : tout vaut « non mesuré », jamais zéro. */
export function unavailableBillingPilotage(): AdminBillingPilotage {
  return {
    windows: WINDOW_DAYS.map((days) => ({ days, ...unmeasured(WINDOW_COUNTS) })),
    subscriptions: unmeasured(SUBSCRIPTION_COUNTS),
  };
}

/**
 * Lit et masque la réponse JSON de `admin_pilotage_billing`. Une réponse incomplète (une fenêtre ou un
 * compteur absent) est rejetée : la carte vaut alors « non mesuré » en entier.
 */
export function parseBillingPilotage(raw: unknown): AdminBillingPilotage {
  const billing = billingSchema.parse(raw);
  return {
    windows: billing.windows.map((window) => ({
      days: window.days,
      ...maskLinkedCounts(readCounts(WINDOW_COUNTS, window), BILLING_WINDOW_GROUPS),
    })),
    subscriptions: maskLinkedCounts(
      readCounts(SUBSCRIPTION_COUNTS, billing.subscriptions),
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

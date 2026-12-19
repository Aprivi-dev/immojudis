/**
 * Format des écarts de facturation, partagé par le rapprochement quotidien (`billing-reconciliation.ts`)
 * et le webhook (`billing-unit-deduction.ts`, écart au règlement d'une déduction). Types et liste des
 * écarts attendus seulement : les deux modules en dépendent sans dépendre l'un de l'autre.
 */
export type BillingDiscrepancyKind =
  /** Stripe facture un abonnement qui ouvre l'accès, aucune ligne ne le porte en base. */
  | "stripe_access_without_row"
  /** Stripe facture un abonnement qui ouvre l'accès, la base n'ouvre pas l'accès. */
  | "stripe_access_database_closed"
  /**
   * Stripe facture un abonnement qui ouvre l'accès, la base l'a coupé après un remboursement ou un
   * litige perdu plus récent que le dernier état d'abonnement appliqué : résilier chez Stripe, ne
   * jamais rouvrir l'accès.
   */
  | "stripe_active_after_payment_reversal"
  /** Stripe facture un abonnement qui ouvre l'accès, la base le suspend pendant un litige ouvert. */
  | "stripe_active_payment_disputed"
  /** La base ouvre l'accès, l'abonnement Stripe n'en ouvre plus ou n'existe plus. */
  | "database_access_stripe_closed"
  | "database_access_stripe_missing"
  /** Comme les deux précédents, mais l'accès vient d'une attribution manuelle encore en vigueur. */
  | "manual_grant_override"
  /** Le Price de l'abonnement n'est dans aucune liste de l'offre Analyse. */
  | "unknown_price"
  /** Le compte indiqué par Stripe n'est pas celui de la ligne en base. */
  | "user_mismatch"
  /** Session d'achat à l'unité payée chez Stripe, sans achat payé en base (déblocage non accordé). */
  | "sale_unlock_paid_without_purchase"
  /** Achat à l'unité déduit d'un premier mois d'abonnement, puis remboursé, contesté ou litige perdu. */
  | "sale_unlock_deducted_then_refunded"
  /**
   * Au paiement d'un premier mois, la base a réglé moins (ou plus) d'achats que le bon appliqué :
   * achat remboursé ou contesté entre le checkout et le paiement. Journalisé par le webhook.
   */
  | "unit_deduction_settlement_mismatch";

/**
 * Écarts voulus par l'exploitant : le rapprochement les compte dans le résumé de sa tâche, sans ouvrir
 * l'alerte. Une attribution depuis l'administration ouvre l'accès sans Stripe, et la base suspend
 * l'accès pendant un litige alors que Stripe continue de facturer.
 */
export const EXPECTED_BILLING_DISCREPANCY_KINDS: ReadonlySet<BillingDiscrepancyKind> = new Set([
  "manual_grant_override",
  "stripe_active_payment_disputed",
]);

export type BillingDiscrepancy = {
  kind: BillingDiscrepancyKind;
  stripeSubscriptionId: string | null;
  userId: string | null;
  detail: string;
  /** Session Checkout en cause (achats à l'unité). */
  stripeCheckoutSessionId?: string | null;
};

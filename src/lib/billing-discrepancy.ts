/**
 * Format des écarts de facturation, partagé par le rapprochement quotidien (`billing-reconciliation.ts`)
 * et le webhook (`billing-unit-deduction.ts`, écart au règlement d'une déduction). Types seulement :
 * les deux modules en dépendent sans dépendre l'un de l'autre.
 */
export type BillingDiscrepancyKind =
  /**
   * Stripe facture un abonnement qui ouvre l'accès, aucune ligne ne le porte en base ; ou un abonnement
   * impayé ou en pause sans ligne pour lui, son client ni son compte (compte supprimé).
   */
  | "stripe_access_without_row"
  /** Stripe facture un abonnement qui ouvre l'accès, la base n'ouvre pas l'accès. */
  | "stripe_access_database_closed"
  /**
   * Stripe facture un abonnement qui ouvre l'accès, la base l'a coupé après un remboursement ou un
   * litige perdu plus récent que le dernier état d'abonnement appliqué : résilier chez Stripe, ne
   * jamais rouvrir l'accès.
   */
  | "stripe_active_after_payment_reversal"
  /**
   * Litige ouvert en base, ligne en pause, mais Stripe prélève encore : les prélèvements n'ont pas
   * été suspendus (pose en échec, ou suspension levée à la main).
   */
  | "stripe_active_payment_disputed"
  /**
   * Prélèvements suspendus pour un litige (suspension qui porte notre repère), litige du compte
   * confirmé ouvert chez Stripe, ligne en pause : l'état voulu pendant une contestation (attendu).
   */
  | "stripe_collection_paused_dispute_open"
  /**
   * Prélèvements suspendus pour un litige sans que ce soit confirmé attendu : aucun litige ouvert en
   * base (litige perdu compris), litige clos chez Stripe ou non relu, ou ligne qui n'est pas en pause.
   */
  | "stripe_dispute_pause_unconfirmed"
  /**
   * Suspension posée pour un litige puis modifiée : date de reprise (Stripe reprendrait les
   * prélèvements à cette date, même en pleine contestation) ou comportement autre que « annuler les
   * factures » (`void`).
   */
  | "stripe_dispute_pause_misconfigured"
  /** Prélèvements suspendus à la main dans Stripe (sans repère de litige) : accès coupé. */
  | "stripe_collection_paused_manually"
  /**
   * Facture ouverte retenue pour un litige (relances arrêtées), abonnement vivant ni suspendu ni en
   * résiliation programmée : ses relances auraient dû reprendre.
   */
  | "stripe_invoice_held_without_suspension"
  /**
   * Facture ouverte aux relances automatiques actives sur un abonnement suspendu pour un litige :
   * Stripe la relance pendant la contestation (retenue en échec, ou collecte remise à la main).
   */
  | "stripe_invoice_collecting_during_dispute"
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
  /**
   * Achat à l'unité dont le paiement a été confirmé après la suppression du compte : rien n'a été
   * débloqué, le paiement est à rembourser. Signalé tant que l'achat reste payé.
   */
  | "sale_unlock_paid_after_account_deletion"
  /** Achat à l'unité déduit d'un premier mois d'abonnement, puis remboursé, contesté ou litige perdu. */
  | "sale_unlock_deducted_then_refunded"
  /** Achat à l'unité contesté en base, dont la contestation est close chez Stripe : l'accès reste suspendu. */
  | "sale_unlock_dispute_closed_unrecorded"
  /**
   * Au paiement d'un premier mois, la base a réglé moins (ou plus) d'achats que le bon appliqué :
   * achat remboursé ou contesté entre le checkout et le paiement. Journalisé par le webhook.
   */
  | "unit_deduction_settlement_mismatch"
  /** Remboursement refusé après coup par la banque : le client n'a pas reçu son argent. */
  | "stripe_refund_failed"
  /** Stripe a refusé la liste des remboursements échoués : le contrôle ne peut pas dire qu'il n'y en a pas. */
  | "stripe_failed_refunds_unread"
  /** La clé Stripe n'a pas le droit de lire les PaymentIntents, les charges ou les litiges. */
  | "stripe_payment_read_refused"
  /** Email de confirmation d'une commande pas envoyé, ou d'issue inconnue, un jour après elle. */
  | "commercial_confirmation_undelivered";

export type BillingDiscrepancy = {
  kind: BillingDiscrepancyKind;
  stripeSubscriptionId: string | null;
  userId: string | null;
  detail: string;
  /** Session Checkout en cause (achats à l'unité, confirmation de commande). */
  stripeCheckoutSessionId?: string | null;
  /** Remboursement en cause (`re_…`). */
  stripeRefundId?: string;
};

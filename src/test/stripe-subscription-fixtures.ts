import type Stripe from "stripe";

/**
 * Abonnement Stripe tel que le rend `subscriptions.retrieve(id, { expand: ["latest_invoice.payments"] })`
 * avec la version d'API épinglée : la dernière facture développée, et ses paiements (`InvoicePayment`).
 */

const CREATED = 1_800_000_000;

/** Paiement d'une facture : `payment_intent` pour une charge qui en a un, sinon `charge`. */
export function invoicePayment(
  payment: { payment_intent: string } | { charge: string },
  status: "open" | "paid" | "canceled" = "paid",
  invoiceId = "in_latest",
): Stripe.InvoicePayment {
  return {
    id: `inpay_${invoiceId}_${Object.values(payment)[0]}`,
    object: "invoice_payment",
    amount_paid: status === "paid" ? 5_900 : null,
    amount_requested: 5_900,
    created: CREATED,
    currency: "eur",
    invoice: invoiceId,
    is_default: true,
    livemode: false,
    payment: {
      type: "payment_intent" in payment ? "payment_intent" : "charge",
      ...payment,
    },
    status,
    status_transitions: {
      canceled_at: status === "canceled" ? CREATED : null,
      paid_at: status === "paid" ? CREATED : null,
    },
  };
}

/** Facture développée avec ses paiements ; `amount_paid` suit les paiements réglés. */
export function expandedInvoice(
  payments: Stripe.InvoicePayment[],
  overrides: Partial<Stripe.Invoice> = {},
): Stripe.Invoice {
  const id = overrides.id ?? "in_latest";
  return {
    id,
    object: "invoice",
    status: payments.some((payment) => payment.status === "paid") ? "paid" : "open",
    amount_due: 5_900,
    amount_paid: payments
      .filter((payment) => payment.status === "paid")
      .reduce((sum, payment) => sum + (payment.amount_paid ?? 0), 0),
    billing_reason: "subscription_cycle",
    payments: {
      object: "list",
      data: payments,
      has_more: false,
      url: `/v1/invoices/${id}/payments`,
    },
    ...overrides,
  } as Stripe.Invoice;
}

export function subscriptionWithLatestInvoice(
  latestInvoice: Stripe.Subscription["latest_invoice"],
  overrides: Partial<Stripe.Subscription> = {},
): Stripe.Subscription {
  return {
    id: "sub_1",
    object: "subscription",
    status: "active",
    customer: "cus_1",
    latest_invoice: latestInvoice,
    items: { data: [{ current_period_end: CREATED + 30 * 86_400 }] },
    ...overrides,
  } as Stripe.Subscription;
}

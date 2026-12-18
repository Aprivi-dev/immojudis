import { describe, expect, it } from "vitest";
import {
  chargePaysLatestInvoice,
  isRevocationCancellation,
  REVOCATION_CANCELLATION_COMMENTS,
  stripeRefundRequiresAccessRevocation,
} from "@/lib/billing-refund-scope";
import {
  expandedInvoice,
  invoicePayment,
  subscriptionWithLatestInvoice,
} from "@/test/stripe-subscription-fixtures";

const charge = { id: "ch_month2", payment_intent: "pi_month2" };

describe("stripeRefundRequiresAccessRevocation", () => {
  it("ne retient que le remboursement intégral, sur le cumul", () => {
    expect(stripeRefundRequiresAccessRevocation(5_900, 1_000)).toBe(false);
    expect(stripeRefundRequiresAccessRevocation(5_900, 5_899)).toBe(false);
    expect(stripeRefundRequiresAccessRevocation(5_900, 5_900)).toBe(true);
    expect(stripeRefundRequiresAccessRevocation(0, 0)).toBe(false);
    expect(stripeRefundRequiresAccessRevocation(5_900, null)).toBe(false);
  });
});

describe("chargePaysLatestInvoice", () => {
  it("reconnaît la charge par le PaymentIntent du paiement réglé de la dernière facture", () => {
    const subscription = subscriptionWithLatestInvoice(
      expandedInvoice([invoicePayment({ payment_intent: "pi_month2" })]),
    );

    expect(chargePaysLatestInvoice(subscription, charge)).toBe(true);
  });

  it("reconnaît une charge sans PaymentIntent par l'identifiant de la charge", () => {
    const subscription = subscriptionWithLatestInvoice(
      expandedInvoice([invoicePayment({ charge: "ch_manual" })]),
    );

    expect(chargePaysLatestInvoice(subscription, { id: "ch_manual", payment_intent: null })).toBe(
      true,
    );
    expect(chargePaysLatestInvoice(subscription, charge)).toBe(false);
    // Ni le paiement ni la charge n'ont de PaymentIntent : l'absence ne vaut pas correspondance.
    expect(chargePaysLatestInvoice(subscription, { id: "ch_other", payment_intent: null })).toBe(
      false,
    );
  });

  it("examine chaque paiement réglé, pas seulement le premier", () => {
    const subscription = subscriptionWithLatestInvoice(
      expandedInvoice([
        invoicePayment({ payment_intent: "pi_other" }),
        invoicePayment({ payment_intent: "pi_month2" }),
      ]),
    );

    expect(chargePaysLatestInvoice(subscription, charge)).toBe(true);
  });

  it("répond non pour la charge d'un mois antérieur : la dernière facture est plus récente", () => {
    const subscription = subscriptionWithLatestInvoice(
      expandedInvoice([invoicePayment({ payment_intent: "pi_month3" }, "paid", "in_month3")], {
        id: "in_month3",
      }),
    );

    expect(chargePaysLatestInvoice(subscription, charge)).toBe(false);
  });

  it("répond non quand la dernière facture est ouverte, sans paiement réglé (past_due)", () => {
    const subscription = subscriptionWithLatestInvoice(expandedInvoice([]), {
      status: "past_due",
    });

    expect(chargePaysLatestInvoice(subscription, charge)).toBe(false);
  });

  it.each(["open", "canceled"] as const)(
    "répond non quand le paiement qui désigne la charge est %s, pas réglé",
    (status) => {
      const subscription = subscriptionWithLatestInvoice(
        expandedInvoice([invoicePayment({ payment_intent: "pi_month2" }, status)]),
      );

      expect(chargePaysLatestInvoice(subscription, charge)).toBe(false);
    },
  );

  it("répond non pour une dernière facture à 0 € sans paiement, ou un abonnement sans facture", () => {
    const zero = subscriptionWithLatestInvoice(
      expandedInvoice([], { amount_due: 0, status: "paid", billing_reason: "manual" }),
    );

    expect(chargePaysLatestInvoice(zero, charge)).toBe(false);
    expect(chargePaysLatestInvoice(subscriptionWithLatestInvoice(null), charge)).toBe(false);
  });

  it("lève une erreur quand la dernière facture ou ses paiements ne sont pas développés", () => {
    expect(() =>
      chargePaysLatestInvoice(subscriptionWithLatestInvoice("in_latest"), charge),
    ).toThrow(/sub_1/);
    expect(() =>
      chargePaysLatestInvoice(
        subscriptionWithLatestInvoice(expandedInvoice([], { payments: undefined })),
        charge,
      ),
    ).toThrow(/sub_1/);
  });
});

describe("isRevocationCancellation", () => {
  it("reconnaît les deux marqueurs de coupure, et rien d'autre", () => {
    expect(isRevocationCancellation(REVOCATION_CANCELLATION_COMMENTS.refund)).toBe(true);
    expect(isRevocationCancellation(REVOCATION_CANCELLATION_COMMENTS.disputeLost)).toBe(true);
    for (const comment of [null, undefined, "", "Trop cher", "immojudis:revocation"]) {
      expect(isRevocationCancellation(comment)).toBe(false);
    }
  });
});

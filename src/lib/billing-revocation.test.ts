import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  subscriptionsRetrieve: vi.fn(),
  subscriptionsCancel: vi.fn(),
}));

vi.mock("stripe", () => ({
  default: class FakeStripe {
    subscriptions = { retrieve: mocks.subscriptionsRetrieve, cancel: mocks.subscriptionsCancel };
  },
}));

import type Stripe from "stripe";
import {
  cancelSubscriptionForRevocation,
  chargePaysLatestInvoice,
  isRevocationCancellation,
  REVOCATION_CANCELLATION_COMMENTS,
  stripeDisputeStatusToPlanStatus,
} from "@/lib/billing-revocation";
import {
  KNOWN_OPEN_DISPUTE_STATUSES,
  stripeDisputeIsCleared,
  stripeDisputeStatusToPaymentState,
} from "@/lib/billing-stripe";
import {
  expandedInvoice,
  invoicePayment,
  subscriptionWithLatestInvoice,
} from "@/test/stripe-subscription-fixtures";

const charge = { id: "ch_month2", payment_intent: "pi_month2" };

describe("statut d'un litige Stripe", () => {
  it("pauses disputed access and restores only a still-valid won dispute", () => {
    const now = new Date("2026-07-14T12:00:00.000Z");
    expect(stripeDisputeStatusToPlanStatus("under_review", "2026-08-01T00:00:00.000Z", now)).toBe(
      "paused",
    );
    expect(stripeDisputeStatusToPlanStatus("lost", "2026-08-01T00:00:00.000Z", now)).toBe(
      "cancelled",
    );
    expect(stripeDisputeStatusToPlanStatus("won", "2026-08-01T00:00:00.000Z", now)).toBe("active");
    expect(stripeDisputeStatusToPlanStatus("won", "2026-07-01T00:00:00.000Z", now)).toBe("expired");
    // Un litige qui n'a jamais abouti rend l'accès, il ne reste pas suspendu à vie.
    for (const cleared of ["warning_closed", "prevented"]) {
      expect(stripeDisputeIsCleared(cleared)).toBe(true);
      expect(stripeDisputeStatusToPlanStatus(cleared, "2026-08-01T00:00:00.000Z", now)).toBe(
        "active",
      );
      expect(stripeDisputeStatusToPaymentState(cleared)).toBe("cleared");
    }
    for (const open of [
      "needs_response",
      "under_review",
      "warning_needs_response",
      "warning_under_review",
    ]) {
      expect(stripeDisputeIsCleared(open)).toBe(false);
      expect(stripeDisputeStatusToPaymentState(open)).toBe("disputed");
    }
    expect(stripeDisputeStatusToPaymentState("under_review")).toBe("disputed");
    expect(stripeDisputeStatusToPaymentState("lost")).toBe("dispute_lost");
    expect(stripeDisputeStatusToPaymentState("won")).toBe("cleared");
  });

  it("ne connaît comme ouverts que les statuts que le webhook écrit en litige ouvert", () => {
    // Exhaustif : un statut ajouté au SDK casse la compilation tant qu'il n'est pas classé ici.
    const openByStatus: Record<Stripe.Dispute.Status, boolean> = {
      needs_response: true,
      under_review: true,
      warning_needs_response: true,
      warning_under_review: true,
      warning_closed: false,
      won: false,
      lost: false,
      prevented: false,
    };
    for (const [status, open] of Object.entries(openByStatus)) {
      expect(KNOWN_OPEN_DISPUTE_STATUSES.has(status), status).toBe(open);
      expect(stripeDisputeStatusToPaymentState(status) === "disputed", status).toBe(open);
    }
    // Statut inconnu : litige pour le webhook (accès coupé), jamais confirmé ouvert.
    expect(stripeDisputeStatusToPaymentState("invented_status")).toBe("disputed");
    expect(KNOWN_OPEN_DISPUTE_STATUSES.has("invented_status")).toBe(false);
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

  it("compte comme réglé un paiement d'un autre statut dont la date de règlement est renseignée", () => {
    const canceledAfterPayment = {
      ...invoicePayment({ payment_intent: "pi_month2" }),
      status: "canceled",
    };
    const subscription = subscriptionWithLatestInvoice(expandedInvoice([canceledAfterPayment]));

    expect(chargePaysLatestInvoice(subscription, charge)).toBe(true);
  });

  it("compte comme réglé un paiement « paid » même sans date de règlement", () => {
    const payment = invoicePayment({ payment_intent: "pi_month2" });
    const undated = { ...payment, status_transitions: { canceled_at: null, paid_at: null } };

    expect(
      chargePaysLatestInvoice(subscriptionWithLatestInvoice(expandedInvoice([undated])), charge),
    ).toBe(true);
  });

  it("lève une erreur quand la liste tronquée des paiements ne contient pas la charge", () => {
    const truncated = (payments: Stripe.InvoicePayment[]) => {
      const invoice = expandedInvoice(payments);
      return subscriptionWithLatestInvoice({
        ...invoice,
        payments: { ...invoice.payments!, has_more: true },
      });
    };

    expect(() =>
      chargePaysLatestInvoice(truncated([invoicePayment({ payment_intent: "pi_other" })]), charge),
    ).toThrow(/in_latest/);
    // La charge est dans la première page : la suite de la liste ne change pas la réponse.
    expect(
      chargePaysLatestInvoice(truncated([invoicePayment({ payment_intent: "pi_month2" })]), charge),
    ).toBe(true);
  });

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
    ).toThrow(/in_latest/);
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

describe("cancelSubscriptionForRevocation", () => {
  const missing = () =>
    Object.assign(new Error("No such subscription: 'sub_1'"), { code: "resource_missing" });
  // Refus sans rapport avec un abonnement déjà résilié, dont le texte parle pourtant de le résilier.
  const unrelatedRefusal = () =>
    Object.assign(new Error("You cannot cancel this subscription right now."), {
      statusCode: 400,
    });

  beforeEach(() => {
    vi.resetAllMocks();
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_revoke");
  });

  it("résilie avec le motif de la coupure", async () => {
    mocks.subscriptionsCancel.mockResolvedValue({ id: "sub_1", status: "canceled" });

    await cancelSubscriptionForRevocation("sub_1", "disputeLost");

    expect(mocks.subscriptionsCancel).toHaveBeenCalledWith("sub_1", {
      cancellation_details: { comment: REVOCATION_CANCELLATION_COMMENTS.disputeLost },
    });
    expect(mocks.subscriptionsRetrieve).not.toHaveBeenCalled();
  });

  it.each(["active", "past_due", "unpaid", "trialing", "paused"])(
    "laisse remonter le refus d'origine quand l'abonnement relu est %s",
    async (status) => {
      const refusal = unrelatedRefusal();
      mocks.subscriptionsCancel.mockRejectedValue(refusal);
      mocks.subscriptionsRetrieve.mockResolvedValue({ id: "sub_1", status });

      await expect(cancelSubscriptionForRevocation("sub_1", "refund")).rejects.toBe(refusal);
    },
  );

  it.each(["canceled", "incomplete_expired"])(
    "tient pour acquise la résiliation d'un abonnement que la relecture montre terminé (%s)",
    async (status) => {
      mocks.subscriptionsCancel.mockRejectedValue(unrelatedRefusal());
      mocks.subscriptionsRetrieve.mockResolvedValue({ id: "sub_1", status });

      await expect(cancelSubscriptionForRevocation("sub_1", "refund")).resolves.toBeUndefined();
    },
  );

  it("tient pour acquise la résiliation d'un abonnement introuvable, à la résiliation ou à la relecture", async () => {
    mocks.subscriptionsCancel.mockRejectedValue(missing());

    await expect(cancelSubscriptionForRevocation("sub_1", "refund")).resolves.toBeUndefined();
    expect(mocks.subscriptionsRetrieve).not.toHaveBeenCalled();

    mocks.subscriptionsCancel.mockRejectedValue(unrelatedRefusal());
    mocks.subscriptionsRetrieve.mockRejectedValue(missing());

    await expect(cancelSubscriptionForRevocation("sub_1", "refund")).resolves.toBeUndefined();
  });

  it("quand la relecture échoue, l'erreur porte le refus de la résiliation et l'échec de la relecture", async () => {
    const readBackFailure = new Error("stripe down");
    mocks.subscriptionsCancel.mockRejectedValue(unrelatedRefusal());
    mocks.subscriptionsRetrieve.mockRejectedValue(readBackFailure);

    const error = await cancelSubscriptionForRevocation("sub_1", "refund").then(
      () => null,
      (rejection: unknown) => rejection,
    );

    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain("You cannot cancel this subscription right now.");
    expect((error as Error).message).toContain("stripe down");
    expect((error as Error).cause).toBe(readBackFailure);
  });
});

import { describe, expect, it } from "vitest";
import { subscriptionRenewal } from "./subscription-renewal";

const PERIOD_END = "2027-01-23T10:00:00.000Z";
const row = (metadata: Record<string, unknown> = {}, columns: Record<string, unknown> = {}) => ({
  status: "active",
  // Écriture de la base, différente de celle de Stripe pour le même instant.
  current_period_end: "2027-01-23T10:00:00+00:00",
  stripe_subscription_id: "sub_1",
  metadata: {
    stripe_status: "active",
    stripe_current_period_end: PERIOD_END,
    cancel_at_period_end: false,
    cancel_at: null,
    stripe_price_amount_cents: 5_900,
    stripe_price_currency: "eur",
    ...metadata,
  },
  ...columns,
});

describe("fin de la période de l'abonnement", () => {
  it("annonce le prochain prélèvement au montant de l'abonnement réel", () => {
    expect(subscriptionRenewal(row())).toEqual({ kind: "renews", amountCents: 5_900 });
    expect(subscriptionRenewal(row({ stripe_price_amount_cents: 4_900 }))).toEqual({
      kind: "renews",
      amountCents: 4_900,
    });
  });

  it("annonce la fin d'un abonnement résilié, marqué ou daté par Stripe", () => {
    expect(subscriptionRenewal(row({ cancel_at_period_end: true }))).toEqual({ kind: "ends" });
    expect(subscriptionRenewal(row({ cancel_at: PERIOD_END }))).toEqual({ kind: "ends" });
  });

  it.each([
    ["paiement en retard", row({ stripe_status: "past_due" }, { status: "past_due" })],
    ["suspendu (litige, prélèvements arrêtés)", row({}, { status: "paused" })],
    ["accès donné sans Stripe", row({}, { stripe_subscription_id: null })],
    ["date posée à la main", row({}, { current_period_end: "2027-06-01T00:00:00.000Z" })],
    ["résiliation à une autre date", row({ cancel_at: "2027-03-01T00:00:00.000Z" })],
    ["ligne d'avant l'enregistrement de cancel_at", row({ cancel_at: undefined })],
    ["montant inconnu", row({ stripe_price_amount_cents: null })],
    ["autre devise", row({ stripe_price_currency: "usd" })],
    ["sans métadonnées", row({}, { metadata: null })],
  ])("n'annonce rien : %s", (_label, subscription) => {
    expect(subscriptionRenewal(subscription)).toBeNull();
  });
});

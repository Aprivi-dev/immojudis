import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: {} }));
vi.mock("stripe", () => ({ default: class FakeStripe {} }));

import {
  classifyPaymentReversals,
  compareSaleUnlockPurchases,
  compareStripeWithDatabase,
  REVERSED_PAYMENT_STATES,
  stripeSubscriptionView,
  type PaymentLifecycleRow,
  type StripeSubscriptionView,
} from "@/lib/billing-reconciliation";
import type Stripe from "stripe";

const NOW = new Date("2026-11-10T12:00:00.000Z");
const FUTURE = "2026-12-10T12:00:00.000Z";
const PAST = "2026-10-01T12:00:00.000Z";
const DAY_MS = 86_400_000;
const beforeNow = (milliseconds: number) => new Date(NOW.getTime() - milliseconds).toISOString();

const stripeSub = (overrides: Partial<StripeSubscriptionView> = {}): StripeSubscriptionView => ({
  id: "sub_1",
  customerId: "cus_1",
  userId: "user-1",
  stripeStatus: "active",
  planStatus: "active",
  currentPeriodEnd: FUTURE,
  priceId: "price_a",
  ...overrides,
});

const row = (overrides: Record<string, unknown> = {}) => ({
  user_id: "user-1",
  plan_code: "analyse",
  status: "active",
  current_period_end: FUTURE,
  stripe_customer_id: "cus_1",
  stripe_subscription_id: "sub_1",
  ...overrides,
});

const compare = (
  stripeSubscriptions: StripeSubscriptionView[],
  rows: ReturnType<typeof row>[],
  acceptedPriceIds = ["price_a"],
) =>
  compareStripeWithDatabase({
    stripeSubscriptions,
    rows: rows as never,
    acceptedPriceIds,
    now: NOW,
  });

describe("rapprochement Stripe / base (lecture seule)", () => {
  it("ne signale rien quand les deux côtés concordent", () => {
    expect(compare([stripeSub()], [row()])).toEqual([]);
  });

  it("ignore un abonnement Stripe terminé et un droit accordé à la main", () => {
    expect(
      compare(
        [stripeSub({ stripeStatus: "canceled", planStatus: "cancelled" })],
        [
          row({ status: "cancelled" }),
          row({ user_id: "admin-grant", stripe_subscription_id: null }),
        ],
      ),
    ).toEqual([]);
  });

  it("signale un client qui paie sans ligne en base", () => {
    const result = compare([stripeSub()], []);
    expect(result).toEqual([
      expect.objectContaining({
        kind: "stripe_access_without_row",
        stripeSubscriptionId: "sub_1",
        userId: "user-1",
      }),
    ]);
  });

  it("signale une ligne qui porte un autre abonnement du même client", () => {
    const result = compare(
      [stripeSub()],
      [row({ stripe_subscription_id: "sub_other", status: "cancelled" })],
    );
    expect(result[0]).toMatchObject({
      kind: "stripe_access_without_row",
      userId: "user-1",
      detail: expect.stringContaining("sub_other"),
    });
  });

  it("signale un client qui paie alors que la base ferme l'accès", () => {
    expect(compare([stripeSub()], [row({ status: "paused" })])).toEqual([
      expect.objectContaining({ kind: "stripe_access_database_closed", userId: "user-1" }),
    ]);
    expect(compare([stripeSub()], [row({ current_period_end: PAST })])).toEqual([
      expect.objectContaining({ kind: "stripe_access_database_closed" }),
    ]);
    expect(compare([stripeSub()], [row({ plan_code: "decouverte" })])).toEqual([
      expect.objectContaining({ kind: "stripe_access_database_closed" }),
    ]);
  });

  it("signale un accès en base dont l'abonnement Stripe est fermé ou inconnu", () => {
    expect(compare([stripeSub({ stripeStatus: "unpaid", planStatus: "paused" })], [row()])).toEqual(
      [expect.objectContaining({ kind: "database_access_stripe_closed" })],
    );
    expect(compare([], [row()])).toEqual([
      expect.objectContaining({ kind: "database_access_stripe_missing" }),
    ]);
  });

  it("signale un Price hors des listes de l'offre Analyse (accès refusé au client)", () => {
    const result = compare(
      [stripeSub({ priceId: "price_new" })],
      [row({ plan_code: "decouverte", status: "active" })],
    );
    expect(result).toEqual([expect.objectContaining({ kind: "unknown_price" })]);
    expect(
      compare([stripeSub({ priceId: "price_new" })], [row()], ["price_a", "price_new"]),
    ).toEqual([]);
  });

  it("ne reconnaît aucun Price quand aucun n'est configuré ou que l'abonnement n'en porte pas (n° 47)", () => {
    expect(compare([stripeSub()], [row()], [])).toEqual([
      expect.objectContaining({ kind: "unknown_price" }),
    ]);
    expect(compare([stripeSub({ priceId: null })], [row()])).toEqual([
      expect.objectContaining({ kind: "unknown_price" }),
    ]);
  });

  it("signale un Price courant au mauvais montant comme Price inconnu, pas un ancien Price déclaré", () => {
    const wrong = stripeSub({ priceAmountCents: 3_000 });
    expect(
      compareStripeWithDatabase({
        stripeSubscriptions: [wrong],
        rows: [row()] as never,
        acceptedPriceIds: ["price_a"],
        currentPriceId: "price_a",
        now: NOW,
      }),
    ).toEqual([expect.objectContaining({ kind: "unknown_price" })]);
    expect(
      compareStripeWithDatabase({
        stripeSubscriptions: [stripeSub({ priceAmountCents: 5_900 })],
        rows: [row()] as never,
        acceptedPriceIds: ["price_a"],
        currentPriceId: "price_a",
        now: NOW,
      }),
    ).toEqual([]);
    // Ancien Price déclaré : accepté quel que soit son montant.
    expect(
      compareStripeWithDatabase({
        stripeSubscriptions: [stripeSub({ priceId: "price_old", priceAmountCents: 4_900 })],
        rows: [row()] as never,
        acceptedPriceIds: ["price_a", "price_old"],
        currentPriceId: "price_a",
        now: NOW,
      }),
    ).toEqual([]);
  });

  it("n'émet pas database_access_stripe_missing quand la liste Stripe est tronquée", () => {
    const args = {
      stripeSubscriptions: [] as StripeSubscriptionView[],
      rows: [row()] as never,
      acceptedPriceIds: ["price_a"],
      now: NOW,
    };
    expect(compareStripeWithDatabase({ ...args, listComplete: false })).toEqual([]);
    expect(compareStripeWithDatabase(args)).toEqual([
      expect.objectContaining({ kind: "database_access_stripe_missing" }),
    ]);
  });

  it("signale un compte qui ne correspond pas", () => {
    expect(compare([stripeSub({ userId: "user-2" })], [row()])).toEqual([
      expect.objectContaining({ kind: "user_mismatch", userId: "user-1" }),
    ]);
  });

  it("ne modifie rien : le résultat est une simple liste d'écarts", () => {
    const rows = [row({ status: "paused" })];
    const before = JSON.stringify(rows);
    compare([stripeSub()], rows);
    expect(JSON.stringify(rows)).toBe(before);
  });
});

describe("impayé (past_due) : délai de grâce de 7 jours", () => {
  // Fin de période enregistrée pour un impayé : le début de la période impayée (premier échec).
  const pastDue = (sinceMs: number) =>
    stripeSub({
      stripeStatus: "past_due",
      planStatus: "past_due",
      currentPeriodEnd: beforeNow(sinceMs),
    });

  it("ne signale rien quand les deux côtés ont coupé après 8 jours d'impayé", () => {
    expect(
      compare(
        [pastDue(8 * DAY_MS)],
        [row({ status: "past_due", current_period_end: beforeNow(8 * DAY_MS) })],
      ),
    ).toEqual([]);
  });

  it("signale un impayé de 6 jours que la base a déjà fermé", () => {
    expect(compare([pastDue(6 * DAY_MS)], [row({ status: "paused" })])).toEqual([
      expect.objectContaining({ kind: "stripe_access_database_closed" }),
    ]);
  });

  it("signale une base encore ouverte quand Stripe est impayé depuis 8 jours", () => {
    expect(compare([pastDue(8 * DAY_MS)], [row()])).toEqual([
      expect.objectContaining({ kind: "database_access_stripe_closed" }),
    ]);
  });

  it("ferme l'accès côté Stripe à 7 jours exactement, pas une milliseconde avant", () => {
    expect(compare([pastDue(7 * DAY_MS)], [row({ status: "paused" })])).toEqual([]);
    expect(compare([pastDue(7 * DAY_MS - 1)], [row({ status: "paused" })])).toEqual([
      expect.objectContaining({ kind: "stripe_access_database_closed" }),
    ]);
  });
});

describe("paiement remboursé, perdu ou contesté : écarts distincts", () => {
  const reclassify = (rowOverrides: Record<string, unknown>, lifecycle: PaymentLifecycleRow[]) => {
    const rows = [row({ stripe_event_created: 1_000, ...rowOverrides })];
    return classifyPaymentReversals({
      discrepancies: compare([stripeSub()], rows),
      rows: rows as never,
      lifecycle,
    }).map((discrepancy) => discrepancy.kind);
  };
  const payment = (state: string, lastEventCreated: number): PaymentLifecycleRow => ({
    user_id: "user-1",
    state,
    last_event_created: lastEventCreated,
  });

  it("litige perdu plus récent que le dernier état d'abonnement : ne pas rouvrir l'accès", () => {
    // Base coupée (`cancelled`) par le litige perdu, résiliation chez Stripe pas encore passée.
    expect(reclassify({ status: "cancelled" }, [payment("dispute_lost", 1_500)])).toEqual([
      "stripe_active_after_payment_reversal",
    ]);
    expect(reclassify({ status: "cancelled" }, [payment("refunded", 1_000)])).toEqual([
      "stripe_active_after_payment_reversal",
    ]);
  });

  it("paiement inversé plus ancien que le dernier état d'abonnement : écart ordinaire", () => {
    expect(reclassify({ status: "cancelled" }, [payment("dispute_lost", 999)])).toEqual([
      "stripe_access_database_closed",
    ]);
    expect(reclassify({ status: "paused" }, [payment("cleared", 2_000)])).toEqual([
      "stripe_access_database_closed",
    ]);
  });

  it("litige ouvert : accès suspendu exprès", () => {
    expect(reclassify({ status: "paused" }, [payment("disputed", 500)])).toEqual([
      "stripe_active_payment_disputed",
    ]);
  });

  it("ne touche qu'aux écarts du compte concerné", () => {
    expect(
      reclassify({ status: "paused" }, [{ ...payment("dispute_lost", 2_000), user_id: "user-2" }]),
    ).toEqual(["stripe_access_database_closed"]);
  });

  it("reprend la règle de la base sur les paiements inversés (migration de l'abonnement remplacé)", () => {
    const migrations = readdirSync(resolve("supabase/migrations"))
      .filter((name) => name.endsWith(".sql"))
      .sort();
    const definitions = migrations.filter((name) =>
      readFileSync(resolve("supabase/migrations", name), "utf8").includes(
        "function public.apply_stripe_subscription_state(",
      ),
    );
    // Une nouvelle définition de la fonction impose de relire `classifyPaymentReversals`.
    expect(definitions.at(-1)).toBe("20261021100000_stripe_superseded_subscription.sql");
    const sql = readFileSync(resolve("supabase/migrations", definitions.at(-1)!), "utf8");
    const sqlStates = /lifecycle\.state in \(([^)]*)\)/
      .exec(sql)?.[1]
      ?.split(",")
      .map((state) => state.trim().replace(/'/g, ""));
    expect(sqlStates?.sort()).toEqual([...REVERSED_PAYMENT_STATES].sort());
    expect(sql).toContain(
      "lifecycle.last_event_created >= coalesce(current_row.stripe_event_created, 0)",
    );
  });
});

describe("attribution manuelle sur une ligne Stripe", () => {
  const SYNCED_AT = "2026-11-01T08:00:00.000Z";
  const grant = (overrides: Record<string, unknown> = {}) => ({
    source: "admin",
    granted_at: "2026-11-05T08:00:00.000Z",
    plan_code: "analyse",
    status: "active",
    current_period_end: FUTURE,
    ...overrides,
  });
  const granted = (overrides: Record<string, unknown> = {}) =>
    row({ synced_at: SYNCED_AT, manual_grant: grant(), ...overrides });
  const cancelled = stripeSub({ stripeStatus: "canceled", planStatus: "cancelled" });

  it("attribution plus récente que la synchronisation, Stripe résilié ou absent : écart attendu", () => {
    expect(compare([cancelled], [granted()])).toEqual([
      expect.objectContaining({ kind: "manual_grant_override", userId: "user-1" }),
    ]);
    expect(compare([], [granted()])).toEqual([
      expect.objectContaining({ kind: "manual_grant_override" }),
    ]);
    // Jamais synchronisée, et fin de période relue dans un autre format par la base.
    expect(
      compare(
        [cancelled],
        [granted({ synced_at: null, current_period_end: "2026-12-10T12:00:00+00:00" })],
      ),
    ).toEqual([expect.objectContaining({ kind: "manual_grant_override" })]);
  });

  it("attribution plus ancienne que la synchronisation : écart ordinaire", () => {
    expect(compare([cancelled], [granted({ synced_at: "2026-11-06T08:00:00.000Z" })])).toEqual([
      expect.objectContaining({ kind: "database_access_stripe_closed" }),
    ]);
  });

  it("ligne changée depuis l'attribution (plan, état, fin de période) : écart ordinaire", () => {
    // Un litige suspend la ligne alors que Stripe facture : client prélevé sans accès.
    expect(compare([stripeSub()], [granted({ status: "paused" })])).toEqual([
      expect.objectContaining({ kind: "stripe_access_database_closed" }),
    ]);
    expect(
      compare(
        [cancelled],
        [granted({ status: "past_due", current_period_end: beforeNow(DAY_MS) })],
      ),
    ).toEqual([expect.objectContaining({ kind: "database_access_stripe_closed" })]);
    expect(
      compare([cancelled], [granted({ current_period_end: "2026-12-20T12:00:00.000Z" })]),
    ).toEqual([expect.objectContaining({ kind: "database_access_stripe_closed" })]);
    // Même fin de période, autre statut qui ouvre l'accès, ou autre plan que celui attribué.
    expect(compare([cancelled], [granted({ status: "trialing" })])).toEqual([
      expect.objectContaining({ kind: "database_access_stripe_closed" }),
    ]);
    expect(
      compare([cancelled], [granted({ manual_grant: grant({ plan_code: "decouverte" }) })]),
    ).toEqual([expect.objectContaining({ kind: "database_access_stripe_closed" })]);
  });

  it("attribution « Découverte » alors que Stripe facture : le client reste prélevé sans accès", () => {
    expect(
      compare(
        [stripeSub()],
        [granted({ plan_code: "decouverte", manual_grant: grant({ plan_code: "decouverte" }) })],
      ),
    ).toEqual([expect.objectContaining({ kind: "stripe_access_database_closed" })]);
  });
});

describe("stripeSubscriptionView", () => {
  it("convertit l'état comme le webhook et lit le Price, le client et le compte", () => {
    const view = stripeSubscriptionView({
      id: "sub_9",
      status: "unpaid",
      customer: { id: "cus_9" },
      metadata: { user_id: "user-9" },
      items: { data: [{ current_period_end: 1_900_000_000, price: { id: "price_z" } }] },
    } as unknown as Stripe.Subscription);
    expect(view).toMatchObject({
      id: "sub_9",
      customerId: "cus_9",
      userId: "user-9",
      stripeStatus: "unpaid",
      planStatus: "paused",
      priceId: "price_z",
    });
  });
});

describe("rapprochement des achats à l'unité", () => {
  const purchase = (overrides: Record<string, unknown> = {}) => ({
    id: "purchase-1",
    user_id: "user-1",
    checkout_session_id: "cs_1",
    state: "paid",
    deducted_checkout_session_id: null,
    updated_at: beforeNow(DAY_MS),
    ...overrides,
  });

  it("ne signale rien quand chaque session payée a son achat payé (ou remboursé ensuite)", () => {
    expect(
      compareSaleUnlockPurchases({
        paidSessions: [
          { id: "cs_1", userId: "user-1" },
          { id: "cs_2", userId: "user-1" },
        ],
        purchases: [purchase(), purchase({ checkout_session_id: "cs_2", state: "refunded" })],
      }),
    ).toEqual([]);
  });

  it("signale une session payée dont l'achat est absent, en attente ou expiré", () => {
    const discrepancies = compareSaleUnlockPurchases({
      paidSessions: [
        { id: "cs_missing", userId: "user-1" },
        { id: "cs_pending", userId: "user-2" },
        { id: "cs_expired", userId: "user-3" },
      ],
      purchases: [
        purchase({ checkout_session_id: "cs_pending", state: "pending" }),
        purchase({ checkout_session_id: "cs_expired", state: "expired" }),
      ],
    });

    expect(discrepancies.map((item) => [item.kind, item.stripeCheckoutSessionId])).toEqual([
      ["sale_unlock_paid_without_purchase", "cs_missing"],
      ["sale_unlock_paid_without_purchase", "cs_pending"],
      ["sale_unlock_paid_without_purchase", "cs_expired"],
    ]);
  });

  it("signale un achat déduit du premier mois puis remboursé, contesté ou perdu en litige", () => {
    const discrepancies = compareSaleUnlockPurchases({
      paidSessions: [],
      purchases: [
        purchase({ id: "refunded", state: "refunded", deducted_checkout_session_id: "cs_sub" }),
        purchase({ id: "lost", state: "dispute_lost", deducted_checkout_session_id: "cs_sub" }),
        purchase({ id: "disputed", state: "disputed", deducted_checkout_session_id: "cs_sub" }),
        purchase({ id: "kept", state: "paid", deducted_checkout_session_id: "cs_sub" }),
        purchase({ id: "plain", state: "refunded" }),
      ],
      now: NOW,
    });

    expect(discrepancies.map((item) => item.kind)).toEqual([
      "sale_unlock_deducted_then_refunded",
      "sale_unlock_deducted_then_refunded",
      "sale_unlock_deducted_then_refunded",
    ]);
    expect(discrepancies[2]?.detail).toMatch(/contesté/);
    expect(discrepancies[0]).toMatchObject({ userId: "user-1", stripeSubscriptionId: null });
  });
});

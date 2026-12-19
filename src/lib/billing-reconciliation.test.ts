import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: {} }));
vi.mock("stripe", () => ({ default: class FakeStripe {} }));

import { manualSubscriptionPayload } from "@/lib/admin-subscriptions";
import {
  billingReconciliationAlertMembers,
  classifyPaymentReversals,
  compareSaleUnlockPurchases,
  compareStripeWithDatabase,
  EXPECTED_BILLING_DISCREPANCY_KINDS,
  OPEN_DISPUTE_STATE,
  REVERSED_PAYMENT_STATES,
  stripeSubscriptionView,
  type PaymentLifecycleRow,
  type StripeSubscriptionView,
  type SubscriptionRow,
} from "@/lib/billing-reconciliation";
import type { BillingDiscrepancy } from "@/lib/billing-discrepancy";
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
  collectionPaused: false,
  pauseDisputeId: null,
  currentPeriodEnd: FUTURE,
  priceId: "price_a",
  ...overrides,
});

const row = (overrides: Partial<SubscriptionRow> = {}): SubscriptionRow => ({
  user_id: "user-1",
  plan_code: "analyse",
  status: "active",
  current_period_end: FUTURE,
  stripe_customer_id: "cus_1",
  stripe_subscription_id: "sub_1",
  stripe_event_created: null,
  manual_grant: null,
  synced_at: null,
  ...overrides,
});

const compare = (
  stripeSubscriptions: StripeSubscriptionView[],
  rows: SubscriptionRow[],
  acceptedPriceIds = ["price_a"],
) =>
  compareStripeWithDatabase({
    stripeSubscriptions,
    rows,
    acceptedPriceIds,
    now: NOW,
  });

describe("écarts attendus", () => {
  it("se limitent à l'attribution manuelle et au litige récent : tout le reste alerte", () => {
    expect([...EXPECTED_BILLING_DISCREPANCY_KINDS].sort()).toEqual([
      "manual_grant_override",
      "stripe_active_payment_disputed",
    ]);
  });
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
        rows: [row()],
        acceptedPriceIds: ["price_a"],
        currentPriceId: "price_a",
        now: NOW,
      }),
    ).toEqual([expect.objectContaining({ kind: "unknown_price" })]);
    expect(
      compareStripeWithDatabase({
        stripeSubscriptions: [stripeSub({ priceAmountCents: 5_900 })],
        rows: [row()],
        acceptedPriceIds: ["price_a"],
        currentPriceId: "price_a",
        now: NOW,
      }),
    ).toEqual([]);
    // Ancien Price déclaré : accepté quel que soit son montant.
    expect(
      compareStripeWithDatabase({
        stripeSubscriptions: [stripeSub({ priceId: "price_old", priceAmountCents: 4_900 })],
        rows: [row()],
        acceptedPriceIds: ["price_a", "price_old"],
        currentPriceId: "price_a",
        now: NOW,
      }),
    ).toEqual([]);
  });

  it("n'émet pas database_access_stripe_missing quand la liste Stripe est tronquée", () => {
    const args = {
      stripeSubscriptions: [] as StripeSubscriptionView[],
      rows: [row()],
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
  const classify = (rowOverrides: Partial<SubscriptionRow>, lifecycle: PaymentLifecycleRow[]) => {
    const rows = [row({ stripe_event_created: 1_000, ...rowOverrides })];
    return classifyPaymentReversals({
      discrepancies: compare([stripeSub()], rows),
      rows,
      lifecycle,
      now: NOW,
    });
  };
  const reclassify = (rowOverrides: Partial<SubscriptionRow>, lifecycle: PaymentLifecycleRow[]) =>
    classify(rowOverrides, lifecycle).map((discrepancy) => discrepancy.kind);
  const NOW_SECONDS = NOW.getTime() / 1000;
  const disputedSince = (seconds: number) => payment("disputed", NOW_SECONDS - seconds);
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

  it("litige ouvert depuis 10 jours, ligne en pause : accès suspendu exprès", () => {
    expect(reclassify({ status: "paused" }, [disputedSince(10 * 86_400)])).toEqual([
      "stripe_active_payment_disputed",
    ]);
  });

  it("litige ouvert depuis 100 jours : alerte, clôture peut-être perdue", () => {
    const [discrepancy] = classify({ status: "paused" }, [disputedSince(100 * 86_400)]);
    expect(discrepancy).toMatchObject({
      kind: "stripe_access_database_closed",
      detail: expect.stringContaining("plus de 90 jours"),
    });
  });

  it("litige récent mais ligne fermée pour une autre raison : alerte", () => {
    const [discrepancy] = classify({ status: "cancelled" }, [disputedSince(86_400)]);
    expect(discrepancy).toMatchObject({
      kind: "stripe_access_database_closed",
      detail: expect.stringContaining("pas en pause"),
    });
  });

  it("litige attendu jusqu'à 90 jours exclus", () => {
    expect(reclassify({ status: "paused" }, [disputedSince(90 * 86_400)])).toEqual([
      "stripe_access_database_closed",
    ]);
    expect(reclassify({ status: "paused" }, [disputedSince(90 * 86_400 - 1)])).toEqual([
      "stripe_active_payment_disputed",
    ]);
  });

  it("reprend la règle du webhook sur le litige ouvert (`userHasOpenPaymentDispute`)", () => {
    const source = readFileSync(resolve("src/lib/billing-dispute-collection.ts"), "utf8");
    const body =
      /export async function userHasOpenPaymentDispute[\s\S]*?\n}/.exec(source)?.[0] ?? "";
    expect(body).toContain('.from("stripe_payment_lifecycle")');
    expect(body).toContain(`.eq("state", "${OPEN_DISPUTE_STATE}")`);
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
  const GRANTED_AT = "2026-11-05T08:00:00.000Z";
  const granted = (overrides: Partial<SubscriptionRow> = {}) =>
    row({ synced_at: SYNCED_AT, manual_grant: grant(), ...overrides });
  // Résilié chez Stripe avant l'attribution.
  const cancelled = stripeSub({
    stripeStatus: "canceled",
    planStatus: "cancelled",
    endedAt: "2026-11-03T08:00:00.000Z",
  });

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

  it("attribution plus ancienne que la synchronisation, ou du même instant : écart ordinaire", () => {
    expect(compare([cancelled], [granted({ synced_at: "2026-11-06T08:00:00.000Z" })])).toEqual([
      expect.objectContaining({ kind: "database_access_stripe_closed" }),
    ]);
    expect(compare([cancelled], [granted({ synced_at: GRANTED_AT })])).toEqual([
      expect.objectContaining({ kind: "database_access_stripe_closed" }),
    ]);
  });

  it("Stripe a cessé d'ouvrir l'accès après l'attribution : écart ordinaire", () => {
    const cancelledAfter = { ...cancelled, endedAt: "2026-11-06T08:00:00.000Z" };
    expect(compare([cancelledAfter], [granted()])).toEqual([
      expect.objectContaining({
        kind: "database_access_stripe_closed",
        detail: expect.stringContaining("ne couvre pas"),
      }),
    ]);
    // Impayé : la grâce de 7 jours finit le 8/11, après l'attribution du 5/11.
    const pastDue = (since: string) =>
      stripeSub({ stripeStatus: "past_due", planStatus: "past_due", currentPeriodEnd: since });
    expect(compare([pastDue("2026-11-01T08:00:00.000Z")], [granted()])).toEqual([
      expect.objectContaining({ kind: "database_access_stripe_closed" }),
    ]);
    // Grâce finie le 27/10, avant l'attribution.
    expect(compare([pastDue("2026-10-20T08:00:00.000Z")], [granted()])).toEqual([
      expect.objectContaining({ kind: "manual_grant_override" }),
    ]);
  });

  it("moment où Stripe a cessé d'ouvrir l'accès inconnu : écart ordinaire", () => {
    expect(
      compare([stripeSub({ stripeStatus: "unpaid", planStatus: "paused" })], [granted()]),
    ).toEqual([expect.objectContaining({ kind: "database_access_stripe_closed" })]);
    expect(compare([{ ...cancelled, endedAt: null }], [granted()])).toEqual([
      expect.objectContaining({ kind: "database_access_stripe_closed" }),
    ]);
  });

  it("lit l'attribution telle que l'administration l'écrit (`manualSubscriptionPayload`)", () => {
    const payload = manualSubscriptionPayload({
      input: {
        target: "user-1",
        planCode: "analyse",
        status: "active",
        currentPeriodEnd: FUTURE,
        note: null,
      },
      user: { id: "user-1" },
      existing: {
        metadata: { synced_at: "2000-01-01T00:00:00.000Z" },
        stripe_customer_id: "cus_1",
        stripe_subscription_id: "sub_1",
      },
      grantedBy: "admin-1",
    });
    const metadata = payload.metadata as Record<string, unknown>;
    const written = row({
      plan_code: payload.plan_code,
      status: payload.status,
      current_period_end: payload.current_period_end,
      manual_grant: metadata.manual_grant,
      synced_at: metadata.synced_at as string,
    });
    expect(compare([{ ...cancelled, endedAt: "2000-01-02T00:00:00.000Z" }], [written])).toEqual([
      expect.objectContaining({ kind: "manual_grant_override" }),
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
      ended_at: null,
      canceled_at: 1_800_000_000,
    } as unknown as Stripe.Subscription);
    expect(view).toMatchObject({
      id: "sub_9",
      customerId: "cus_9",
      userId: "user-9",
      stripeStatus: "unpaid",
      planStatus: "paused",
      priceId: "price_z",
      endedAt: new Date(1_800_000_000_000).toISOString(),
      collectionPaused: false,
      pauseDisputeId: null,
    });
  });
});

describe("encaissement suspendu chez Stripe (litige ou suspension à la main)", () => {
  const pausedForDispute = () =>
    stripeSubscriptionView({
      id: "sub_1",
      status: "active",
      customer: "cus_1",
      metadata: { user_id: "user-1", immojudis_dispute_pause: "dp_1" },
      pause_collection: { behavior: "void", resumes_at: null },
      items: { data: [{ current_period_end: 1_900_000_000, price: { id: "price_a" } }] },
      ended_at: null,
      canceled_at: null,
    } as unknown as Stripe.Subscription);

  it("convertit un abonnement actif suspendu en pause, avec le litige de la suspension", () => {
    expect(pausedForDispute()).toMatchObject({
      stripeStatus: "active",
      planStatus: "paused",
      collectionPaused: true,
      pauseDisputeId: "dp_1",
    });
  });

  it("signale une base qui ouvre l'accès d'un abonnement suspendu", () => {
    expect(compare([pausedForDispute()], [row({ status: "active" })])).toEqual([
      expect.objectContaining({
        kind: "database_access_stripe_closed",
        detail: expect.stringContaining("encaissement suspendu"),
      }),
    ]);
  });

  it("ne compte pas comme prélevé sans accès un abonnement suspendu dont la ligne est en pause", () => {
    expect(compare([pausedForDispute()], [row({ status: "paused" })])).toEqual([]);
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

describe("membres de l'alerte", () => {
  const fingerprint = (identifier: string) =>
    createHash("sha256").update(identifier).digest("hex").slice(0, 12);
  const discrepancy = (overrides: Partial<BillingDiscrepancy>): BillingDiscrepancy => ({
    kind: "stripe_access_database_closed",
    stripeSubscriptionId: "sub_1",
    userId: "user-1",
    detail: "Écart.",
    ...overrides,
  });

  it("un membre par écart, `<type>:<empreinte>` de l'objet Stripe, sinon du compte", () => {
    expect(
      billingReconciliationAlertMembers([
        discrepancy({ kind: "unknown_price" }),
        discrepancy({
          kind: "sale_unlock_paid_without_purchase",
          stripeSubscriptionId: null,
          stripeCheckoutSessionId: "cs_1",
        }),
        discrepancy({ kind: "user_mismatch", stripeSubscriptionId: null, userId: "user-2" }),
      ]),
    ).toEqual([
      `sale_unlock_paid_without_purchase:${fingerprint("cs_1")}`,
      `unknown_price:${fingerprint("sub_1")}`,
      `user_mismatch:${fingerprint("user-2")}`,
    ]);
  });

  it("n'emporte aucun identifiant en clair", () => {
    const members = billingReconciliationAlertMembers([
      discrepancy({ stripeSubscriptionId: "sub_secret", userId: "user-secret" }),
      discrepancy({ stripeSubscriptionId: null, stripeCheckoutSessionId: "cs_secret" }),
      discrepancy({ stripeSubscriptionId: null, userId: "user-only" }),
    ]);
    expect(members).toHaveLength(3);
    for (const member of members) {
      expect(member).toMatch(/^[a-z_]+:[0-9a-f]{12}$/);
      expect(member).not.toMatch(/secret|only|sub_|cs_|user/);
    }
  });

  it("trie et retire les doublons, sans borne : la base garde les 500 premiers", () => {
    const many = Array.from({ length: 600 }, (_, index) =>
      discrepancy({ stripeSubscriptionId: `sub_${index}` }),
    );
    const members = billingReconciliationAlertMembers([...many, ...many]);

    expect(members).toHaveLength(600);
    expect(members).toEqual([...members].sort());
  });

  it("deux types d'écart sur le même abonnement font deux membres", () => {
    expect(
      billingReconciliationAlertMembers([
        discrepancy({ kind: "unknown_price" }),
        discrepancy({ kind: "user_mismatch" }),
        discrepancy({ kind: "unknown_price" }),
      ]),
    ).toEqual([`unknown_price:${fingerprint("sub_1")}`, `user_mismatch:${fingerprint("sub_1")}`]);
  });
});

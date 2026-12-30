import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: {} }));
vi.mock("stripe", () => ({ default: class FakeStripe {} }));

import { manualSubscriptionPayload } from "@/lib/admin-subscriptions";
import {
  billingReconciliationAlertMembers,
  classifyByPaymentLifecycle,
  compareOpenInvoices,
  compareSaleUnlockPurchases,
  compareStripeWithDatabase,
  EXPECTED_BILLING_DISCREPANCY_KINDS,
  OPEN_DISPUTE_STATE,
  REVERSED_PAYMENT_STATES,
  stripeSubscriptionView,
  type OpenInvoice,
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
  collectionPausedForDispute: false,
  collectionPauseBehavior: null,
  collectionResumesAt: null,
  disputeHoldsReleasable: true,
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
  it("se limitent à l'attribution manuelle et à la suspension d'un litige confirmé ouvert : tout le reste alerte", () => {
    expect([...EXPECTED_BILLING_DISCREPANCY_KINDS].sort()).toEqual([
      "manual_grant_override",
      "stripe_collection_paused_dispute_open",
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

  it.each(["unpaid", "paused"] as const)(
    "signale un abonnement %s d'un compte supprimé, pas l'ancien abonnement d'un compte existant",
    (stripeStatus) => {
      const dormant = stripeSub({ stripeStatus, planStatus: "paused" });
      expect(compare([dormant], [])).toEqual([
        expect.objectContaining({
          kind: "stripe_access_without_row",
          stripeSubscriptionId: "sub_1",
        }),
      ]);
      expect(
        compare([dormant], [row({ stripe_subscription_id: "sub_other", status: "cancelled" })]),
      ).toEqual([]);
      // Compte à deux clients Stripe : sa ligne porte l'autre client.
      expect(
        compare(
          [dormant],
          [
            row({
              stripe_customer_id: "cus_other",
              stripe_subscription_id: "sub_other",
              status: "cancelled",
            }),
          ],
        ),
      ).toEqual([]);
    },
  );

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
        stripeSubscriptions: [stripeSub({ priceAmountCents: 1_800 })],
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
    return classifyByPaymentLifecycle({
      discrepancies: compare([stripeSub()], rows),
      rows,
      lifecycle,
      disputes: { open: new Set(), closed: new Set() },
    });
  };
  const reclassify = (rowOverrides: Partial<SubscriptionRow>, lifecycle: PaymentLifecycleRow[]) =>
    classify(rowOverrides, lifecycle).map((discrepancy) => discrepancy.kind);
  const payment = (state: string, lastEventCreated: number): PaymentLifecycleRow => ({
    user_id: "user-1",
    payment_intent_id: "pi_1",
    state,
    last_event_created: lastEventCreated,
    stripe_subscription_id: null,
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

  it("litige ouvert, ligne en pause, Stripe prélève encore : prélèvements non suspendus, alerte", () => {
    const [discrepancy] = classify({ status: "paused" }, [payment("disputed", 2_000)]);
    expect(discrepancy).toMatchObject({
      kind: "stripe_active_payment_disputed",
      detail: expect.stringContaining("les prélèvements ne sont pas suspendus"),
    });
    expect(discrepancy?.detail).not.toContain("accès suspendu jusqu'à sa clôture");
    expect(EXPECTED_BILLING_DISCREPANCY_KINDS.has("stripe_active_payment_disputed")).toBe(false);
  });

  it("litige ouvert mais ligne fermée pour une autre raison : alerte", () => {
    const [discrepancy] = classify({ status: "cancelled" }, [payment("disputed", 2_000)]);
    expect(discrepancy).toMatchObject({
      kind: "stripe_access_database_closed",
      detail: expect.stringContaining("pas en pause"),
    });
  });

  it("reprend la règle du webhook sur le litige ouvert (`billing-dispute-collection.ts`)", () => {
    const source = readFileSync(resolve("src/lib/billing-dispute-collection.ts"), "utf8");
    const body = /async function openPaymentDisputes[\s\S]*?\n}/.exec(source)?.[0] ?? "";
    expect(body).toContain('.from("stripe_payment_lifecycle")');
    expect(body).toContain(`.eq("state", "${OPEN_DISPUTE_STATE}")`);
  });

  it.each(["dispute_lost", "disputed"])(
    "paiement %s d'un autre abonnement du compte : l'écart de l'abonnement en cours reste ordinaire",
    (state) => {
      const of = (subscriptionId: string) => [
        { ...payment(state, 2_000), stripe_subscription_id: subscriptionId },
      ];
      expect(reclassify({ status: "paused" }, of("sub_old"))).toEqual([
        "stripe_access_database_closed",
      ]);
      expect(reclassify({ status: "paused" }, of("sub_1"))).not.toEqual([
        "stripe_access_database_closed",
      ]);
    },
  );

  it("ne touche qu'aux écarts du compte concerné", () => {
    expect(
      reclassify({ status: "paused" }, [{ ...payment("dispute_lost", 2_000), user_id: "user-2" }]),
    ).toEqual(["stripe_access_database_closed"]);
  });

  it("reprend la règle de la base sur les paiements inversés (dernière migration de la fonction)", () => {
    const migrations = readdirSync(resolve("supabase/migrations"))
      .filter((name) => name.endsWith(".sql"))
      .sort();
    const definitions = migrations.filter((name) =>
      readFileSync(resolve("supabase/migrations", name), "utf8").includes(
        "function public.apply_stripe_subscription_state(",
      ),
    );
    // Une nouvelle définition de la fonction impose de relire `classifyByPaymentLifecycle`.
    expect(definitions.at(-1)).toBe("20270105001400_payment_state_follows_its_subscription.sql");
    const sql = readFileSync(resolve("supabase/migrations", definitions.at(-1)!), "utf8");
    const sqlStates = /lifecycle\.state in \(([^)]*)\)/
      .exec(sql)?.[1]
      ?.split(",")
      .map((state) => state.trim().replace(/'/g, ""));
    expect(sqlStates?.sort()).toEqual([...REVERSED_PAYMENT_STATES].sort());
    expect(sql).toContain(
      "lifecycle.last_event_created >= coalesce(current_row.stripe_event_created, 0)",
    );
    // Même portée que `paymentConcernsSubscription`.
    expect(sql.replace(/\s+/g, " ")).toContain(
      "( lifecycle.stripe_subscription_id is null or lifecycle.stripe_subscription_id = p_stripe_subscription_id )",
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

  it("seul un abonnement vivant suspendu perd sa fin d'accès connue", () => {
    const paused = { collectionPaused: true, collectionPauseBehavior: "void" as const };
    // Terminé avant l'attribution, suspension restée en place : sa fin reste connue, l'attribution couvre.
    expect(
      compare(
        [
          {
            ...cancelled,
            ...paused,
            collectionPausedForDispute: true,
            disputeHoldsReleasable: false,
          },
        ],
        [granted()],
      ),
    ).toEqual([expect.objectContaining({ kind: "manual_grant_override" })]);
    // Impayé dont la grâce a fini le 27/10, avant l'attribution du 5/11.
    const pastDue = stripeSub({
      stripeStatus: "past_due",
      planStatus: "past_due",
      currentPeriodEnd: "2026-10-20T08:00:00.000Z",
    });
    expect(compare([pastDue], [granted()])).toEqual([
      expect.objectContaining({ kind: "manual_grant_override" }),
    ]);
    // Le même impayé suspendu, même à la main (sans repère) : fin inconnue, l'attribution ne couvre pas.
    const pausedByHand = {
      ...pastDue,
      ...paused,
      planStatus: "paused",
      disputeHoldsReleasable: false,
    };
    expect(compare([pausedByHand], [granted()])).toEqual([
      expect.objectContaining({ kind: "stripe_collection_paused_manually" }),
      expect.objectContaining({ kind: "database_access_stripe_closed" }),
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
    });
  });
});

/** Abonnement Stripe actif, prélèvements suspendus pour le litige `dp_1` comme le webhook les suspend. */
const stripeObject = (overrides: Record<string, unknown> = {}) =>
  ({
    id: "sub_1",
    status: "active",
    customer: "cus_1",
    metadata: { user_id: "user-1", immojudis_dispute_pause: "dp_1" },
    pause_collection: { behavior: "void", resumes_at: null },
    cancel_at_period_end: false,
    cancel_at: null,
    items: { data: [{ current_period_end: 1_900_000_000, price: { id: "price_a" } }] },
    ended_at: null,
    canceled_at: null,
    ...overrides,
  }) as unknown as Stripe.Subscription;
const pausedForDispute = (overrides: Record<string, unknown> = {}) =>
  stripeSubscriptionView(stripeObject(overrides));

describe("encaissement suspendu chez Stripe (litige ou suspension à la main)", () => {
  const pausedManually = () => pausedForDispute({ metadata: { user_id: "user-1" } });
  const kinds = (discrepancies: BillingDiscrepancy[]) => discrepancies.map((item) => item.kind);

  it("convertit un abonnement actif suspendu en pause, avec le repère du litige", () => {
    expect(pausedForDispute()).toMatchObject({
      stripeStatus: "active",
      planStatus: "paused",
      collectionPaused: true,
      collectionPausedForDispute: true,
      collectionPauseBehavior: "void",
      collectionResumesAt: null,
      disputeHoldsReleasable: false,
    });
    expect(pausedManually()).toMatchObject({
      collectionPaused: true,
      collectionPausedForDispute: false,
    });
    // Le repère sans suspension ne compte pas : la suspension a été levée.
    expect(pausedForDispute({ pause_collection: null })).toMatchObject({
      collectionPaused: false,
      collectionPausedForDispute: false,
    });
    expect(
      pausedForDispute({ pause_collection: { behavior: "void", resumes_at: 1_900_000_000 } }),
    ).toMatchObject({ collectionResumesAt: new Date(1_900_000_000_000).toISOString() });
    // Relâche des factures retenues : la règle de la reprise (`disputeHoldsReleasable`).
    const lifted = { pause_collection: null };
    expect(pausedForDispute(lifted).disputeHoldsReleasable).toBe(true);
    expect(pausedForDispute({ ...lifted, cancel_at_period_end: true }).disputeHoldsReleasable).toBe(
      false,
    );
    expect(pausedForDispute({ ...lifted, cancel_at: 1_900_000_000 }).disputeHoldsReleasable).toBe(
      false,
    );
    expect(pausedForDispute({ ...lifted, status: "canceled" }).disputeHoldsReleasable).toBe(false);
  });

  it("signale une base qui ouvre l'accès d'un abonnement suspendu", () => {
    expect(compare([pausedForDispute()], [row({ status: "active" })])).toEqual([
      expect.objectContaining({ kind: "stripe_dispute_pause_unconfirmed" }),
      expect.objectContaining({
        kind: "database_access_stripe_closed",
        detail: expect.stringContaining("encaissement suspendu"),
      }),
    ]);
  });

  it("suspension d'un litige, ligne en pause : jamais prélevé sans accès, alerte tant que le litige n'est pas confirmé", () => {
    expect(compare([pausedForDispute()], [row({ status: "paused" })])).toEqual([
      expect.objectContaining({
        kind: "stripe_dispute_pause_unconfirmed",
        stripeSubscriptionId: "sub_1",
        userId: "user-1",
        detail: expect.stringContaining("sans date de reprise"),
      }),
    ]);
  });

  it("rattache l'écart de suspension au compte de la ligne, même sans compte chez Stripe", () => {
    const anonymous = pausedForDispute({ metadata: { immojudis_dispute_pause: "dp_1" } });
    expect(compare([anonymous], [row({ status: "paused" })])).toEqual([
      expect.objectContaining({ kind: "stripe_dispute_pause_unconfirmed", userId: "user-1" }),
    ]);
  });

  it("suspension posée à la main, sans repère : alerte à part", () => {
    expect(compare([pausedManually()], [row({ status: "paused" })])).toEqual([
      expect.objectContaining({
        kind: "stripe_collection_paused_manually",
        detail: expect.stringContaining("posée à la main"),
      }),
    ]);
  });

  it("suspension avec une date de reprise : alerte, que la suspension porte le repère ou non", () => {
    const resumes = { pause_collection: { behavior: "void", resumes_at: 1_900_000_000 } };
    const marked = compare([pausedForDispute(resumes)], [row({ status: "paused" })]);
    expect(marked).toEqual([
      expect.objectContaining({
        kind: "stripe_dispute_pause_misconfigured",
        detail: expect.stringContaining("reprise prévue le"),
      }),
    ]);
    expect(marked[0]?.detail).toContain("retirer la date");
    expect(marked[0]?.detail).not.toContain("remettre « annuler les factures »");
    const manual = compare(
      [pausedForDispute({ ...resumes, metadata: { user_id: "user-1" } })],
      [row({ status: "paused" })],
    );
    expect(manual).toEqual([
      expect.objectContaining({
        kind: "stripe_collection_paused_manually",
        detail: expect.stringContaining("reprise prévue le"),
      }),
    ]);
    // Jamais attendu, même avec un litige confirmé ouvert chez Stripe.
    const classified = classifyByPaymentLifecycle({
      discrepancies: marked,
      rows: [row({ status: "paused" })],
      lifecycle: [disputed()],
      disputes: { open: new Set(["pi_1"]), closed: new Set() },
    });
    expect(kinds(classified)).toEqual(["stripe_dispute_pause_misconfigured"]);
    expect(EXPECTED_BILLING_DISCREPANCY_KINDS.has("stripe_dispute_pause_misconfigured")).toBe(
      false,
    );
  });

  it("suspension d'un litige qui n'annule plus les factures : alerte, même litige confirmé ouvert", () => {
    for (const behavior of ["keep_as_draft", "mark_uncollectible"]) {
      const marked = compare(
        [pausedForDispute({ pause_collection: { behavior, resumes_at: null } })],
        [row({ status: "paused" })],
      );
      expect(marked).toEqual([
        expect.objectContaining({
          kind: "stripe_dispute_pause_misconfigured",
          detail: expect.stringContaining(`comportement ${behavior}`),
        }),
      ]);
      expect(marked[0]?.detail).toContain("remettre « annuler les factures »");
      expect(marked[0]?.detail).not.toContain("retirer la date");
      const classified = classifyByPaymentLifecycle({
        discrepancies: marked,
        rows: [row({ status: "paused" })],
        lifecycle: [disputed()],
        disputes: { open: new Set(["pi_1"]), closed: new Set() },
      });
      expect(kinds(classified)).toEqual(["stripe_dispute_pause_misconfigured"]);
    }
    // Les deux à la fois : un seul écart, qui dit les deux gestes.
    const both = compare(
      [pausedForDispute({ pause_collection: { behavior: "keep_as_draft", resumes_at: 1 } })],
      [row({ status: "paused" })],
    );
    expect(kinds(both)).toEqual(["stripe_dispute_pause_misconfigured"]);
    expect(both[0]?.detail).toMatch(/retirer la date.*remettre « annuler les factures »/);
  });

  it("suspension d'un litige sur un abonnement sans ligne en base : alerte", () => {
    const discrepancies = compare([pausedForDispute()], []);
    expect(discrepancies).toEqual([
      expect.objectContaining({
        kind: "stripe_dispute_pause_unconfirmed",
        userId: "user-1",
        detail: expect.stringContaining("Base : aucune ligne"),
      }),
      expect.objectContaining({ kind: "stripe_access_without_row" }),
    ]);
    // Même avec un litige confirmé ouvert chez Stripe : la ligne n'est pas en pause.
    const classified = classifyByPaymentLifecycle({
      discrepancies,
      rows: [],
      lifecycle: [disputed()],
      disputes: { open: new Set(["pi_1"]), closed: new Set() },
    });
    expect(classified).toEqual([
      expect.objectContaining({
        kind: "stripe_dispute_pause_unconfirmed",
        detail: expect.stringContaining("pas en pause"),
      }),
      expect.objectContaining({ kind: "stripe_access_without_row" }),
    ]);
  });

  it("contrôle aussi la suspension d'un abonnement impayé (unpaid), pas celle d'un abonnement terminé", () => {
    expect(
      kinds(compare([pausedForDispute({ status: "unpaid" })], [row({ status: "paused" })])),
    ).toEqual(["stripe_dispute_pause_unconfirmed"]);
    expect(
      compare([pausedForDispute({ status: "canceled" })], [row({ status: "cancelled" })]),
    ).toEqual([]);
    expect(
      compare([pausedForDispute({ status: "incomplete_expired" })], [row({ status: "expired" })]),
    ).toEqual([]);
  });

  const disputed = (overrides: Partial<PaymentLifecycleRow> = {}): PaymentLifecycleRow => ({
    user_id: "user-1",
    payment_intent_id: "pi_1",
    state: "disputed",
    last_event_created: 2_000,
    stripe_subscription_id: null,
    ...overrides,
  });
  const classifyPause = ({
    status = "paused",
    lifecycle = [disputed()],
    open = [] as string[],
    closed = [] as string[],
  }: {
    status?: string;
    lifecycle?: PaymentLifecycleRow[];
    open?: string[];
    closed?: string[];
  } = {}) => {
    const rows = [row({ status, stripe_event_created: 1_000 })];
    return classifyByPaymentLifecycle({
      discrepancies: compare([pausedForDispute()], rows),
      rows,
      lifecycle,
      disputes: { open: new Set(open), closed: new Set(closed) },
    });
  };

  it("litige confirmé ouvert chez Stripe, ligne en pause : écart attendu", () => {
    const [discrepancy] = classifyPause({ open: ["pi_1"] });
    expect(discrepancy?.kind).toBe("stripe_collection_paused_dispute_open");
    expect(EXPECTED_BILLING_DISCREPANCY_KINDS.has("stripe_collection_paused_dispute_open")).toBe(
      true,
    );
  });

  it("un seul litige du compte confirmé ouvert suffit, même si le repère porte un litige clos", () => {
    const lifecycle = [disputed(), disputed({ payment_intent_id: "pi_2" })];
    expect(kinds(classifyPause({ lifecycle, open: ["pi_2"], closed: ["pi_1"] }))).toEqual([
      "stripe_collection_paused_dispute_open",
    ]);
  });

  it("suspendu pour son litige, la ligne porte un autre abonnement actif : écart attendu", () => {
    const rows = [row({ stripe_subscription_id: "sub_current", stripe_event_created: 1_000 })];
    const classified = classifyByPaymentLifecycle({
      discrepancies: compare([pausedForDispute()], rows).filter(
        (discrepancy) => discrepancy.kind === "stripe_dispute_pause_unconfirmed",
      ),
      rows,
      lifecycle: [disputed({ stripe_subscription_id: pausedForDispute().id })],
      disputes: { open: new Set(["pi_1"]), closed: new Set() },
    });
    expect(kinds(classified)).toEqual(["stripe_collection_paused_dispute_open"]);
  });

  it("litige ouvert en base mais clos chez Stripe : alerte, clôture non reçue", () => {
    expect(classifyPause({ closed: ["pi_1"] })).toEqual([
      expect.objectContaining({
        kind: "stripe_dispute_pause_unconfirmed",
        detail: expect.stringContaining("clôture non reçue"),
      }),
    ]);
  });

  it("litige non relu chez Stripe (erreur, plafond) : alerte, jamais attendu", () => {
    expect(classifyPause()).toEqual([
      expect.objectContaining({
        kind: "stripe_dispute_pause_unconfirmed",
        detail: expect.stringContaining("non confirmé chez Stripe"),
      }),
    ]);
    // Un litige clos et un autre non relu : le doute l'emporte.
    const lifecycle = [disputed(), disputed({ payment_intent_id: "pi_2" })];
    expect(classifyPause({ lifecycle, closed: ["pi_1"] })[0]?.detail).toContain(
      "non confirmé chez Stripe",
    );
  });

  it("aucun litige ouvert en base : alerte, la reprise n'a pas été faite", () => {
    expect(classifyPause({ lifecycle: [disputed({ state: "cleared" })] })).toEqual([
      expect.objectContaining({
        kind: "stripe_dispute_pause_unconfirmed",
        detail: expect.stringContaining("aurait dû être levée"),
      }),
    ]);
    // Le litige d'un autre compte ne compte pas.
    expect(
      kinds(classifyPause({ lifecycle: [disputed({ user_id: "user-2" })], open: ["pi_1"] })),
    ).toEqual(["stripe_dispute_pause_unconfirmed"]);
  });

  it("litige confirmé ouvert mais ligne qui n'est pas en pause : alerte", () => {
    expect(classifyPause({ status: "active", open: ["pi_1"] })).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "stripe_dispute_pause_unconfirmed",
          detail: expect.stringContaining("pas en pause"),
        }),
      ]),
    );
  });

  it("aucun litige ouvert en base, litige perdu sur le compte : vérifier son issue, ne pas lever", () => {
    // Litige perdu plus ancien que le dernier état d'abonnement : pas un paiement inversé récent.
    const [discrepancy] = classifyPause({
      lifecycle: [disputed({ state: "dispute_lost", last_event_created: 500 })],
    });
    expect(discrepancy).toMatchObject({
      kind: "stripe_dispute_pause_unconfirmed",
      detail: expect.stringContaining("un litige perdu sur le compte"),
    });
    expect(discrepancy?.detail).toContain("ne pas lever la suspension");
    expect(discrepancy?.detail).not.toContain("aurait dû être levée");
  });

  it("litige ouvert en base et ancien litige perdu (compte réabonné) : le litige ouvert décide", () => {
    const lifecycle = [
      disputed({ payment_intent_id: "pi_old", state: "dispute_lost", last_event_created: 500 }),
      disputed(),
    ];
    expect(kinds(classifyPause({ lifecycle, open: ["pi_1"] }))).toEqual([
      "stripe_collection_paused_dispute_open",
    ]);
    const [unread] = classifyPause({ lifecycle });
    expect(unread?.detail).toContain("non confirmé chez Stripe");
    expect(unread?.detail).not.toContain("litige perdu");
  });

  it("litige perdu plus récent que le dernier état d'abonnement : résilier, même suspendu", () => {
    expect(
      kinds(
        classifyPause({
          status: "cancelled",
          lifecycle: [disputed({ state: "dispute_lost" })],
          open: ["pi_1"],
        }),
      ),
    ).toEqual(["stripe_active_after_payment_reversal"]);
  });

  it("impayé suspendu pour un litige, attribution manuelle après la suspension : ne la couvre pas", () => {
    // `past_due` suspendu : converti en pause. Un abonnement vivant suspendu n'a pas de fin d'accès
    // connue (l'accès reprend à la levée), quelle que soit sa période : l'attribution ne couvre
    // jamais l'écart, qui alerte.
    const nowUnix = Math.floor(NOW.getTime() / 1000);
    const pastDue = (periodEndUnix: number) =>
      pausedForDispute({
        status: "past_due",
        items: {
          data: [
            {
              current_period_start: periodEndUnix - 30 * 86_400,
              current_period_end: periodEndUnix,
              price: { id: "price_a" },
            },
          ],
        },
      });
    expect(pastDue(nowUnix)).toMatchObject({ stripeStatus: "past_due", planStatus: "paused" });
    const granted = row({
      synced_at: beforeNow(2 * DAY_MS),
      manual_grant: {
        source: "admin",
        granted_at: beforeNow(DAY_MS),
        plan_code: "analyse",
        status: "active",
        current_period_end: FUTURE,
      },
    });
    // Période en cours, et période échue depuis 20 jours (grâce finie bien avant l'attribution).
    for (const periodEndUnix of [nowUnix + 10 * 86_400, nowUnix - 20 * 86_400]) {
      expect(kinds(compare([pastDue(periodEndUnix)], [granted]))).toEqual([
        "stripe_dispute_pause_unconfirmed",
        "database_access_stripe_closed",
      ]);
    }
  });
});

describe("factures ouvertes pendant un litige", () => {
  const invoice = (overrides: Partial<OpenInvoice> = {}): OpenInvoice => ({
    id: "in_1",
    subscriptionId: "sub_1",
    heldForDispute: true,
    collecting: false,
    ...overrides,
  });
  const collecting = () => invoice({ heldForDispute: false, collecting: true });
  const lifted = (overrides: Record<string, unknown> = {}) =>
    pausedForDispute({ pause_collection: null, metadata: { user_id: "user-1" }, ...overrides });
  const compareInvoices = (
    stripeSubscriptions: StripeSubscriptionView[],
    invoices = [invoice()],
    listComplete = true,
  ) => compareOpenInvoices({ invoices, stripeSubscriptions, listComplete });

  it("facture retenue, abonnement vivant ni suspendu ni en résiliation programmée : alerte", () => {
    for (const status of ["active", "past_due", "unpaid"]) {
      expect(compareInvoices([lifted({ status })]), status).toEqual([
        expect.objectContaining({
          kind: "stripe_invoice_held_without_suspension",
          stripeSubscriptionId: "sub_1",
          userId: "user-1",
          detail: expect.stringContaining("in_1"),
        }),
      ]);
    }
  });

  it("facture retenue, abonnement suspendu, en résiliation programmée ou terminé : rien à signaler", () => {
    expect(compareInvoices([pausedForDispute()])).toEqual([]);
    expect(compareInvoices([pausedForDispute({ metadata: { user_id: "user-1" } })])).toEqual([]);
    expect(compareInvoices([lifted({ cancel_at_period_end: true })])).toEqual([]);
    expect(compareInvoices([lifted({ cancel_at: 1_900_000_000 })])).toEqual([]);
    expect(compareInvoices([lifted({ status: "canceled" })])).toEqual([]);
    expect(compareInvoices([lifted({ status: "incomplete_expired" })])).toEqual([]);
  });

  it("facture retenue, abonnement introuvable : alerte, sauf si la liste des abonnements est tronquée", () => {
    expect(compareInvoices([])).toEqual([
      expect.objectContaining({
        kind: "stripe_invoice_held_without_suspension",
        detail: expect.stringContaining("introuvable"),
      }),
    ]);
    expect(compareInvoices([], [invoice()], false)).toEqual([]);
    expect(compareInvoices([], [invoice({ subscriptionId: null })], false)).toEqual([
      expect.objectContaining({ kind: "stripe_invoice_held_without_suspension" }),
    ]);
  });

  it("facture relancée pendant une suspension de litige : alerte, résiliation programmée comprise", () => {
    for (const subscription of [
      pausedForDispute(),
      pausedForDispute({ status: "past_due" }),
      pausedForDispute({ cancel_at_period_end: true }),
      pausedForDispute({ pause_collection: { behavior: "void", resumes_at: 1_900_000_000 } }),
    ]) {
      expect(compareInvoices([subscription], [collecting()])).toEqual([
        expect.objectContaining({
          kind: "stripe_invoice_collecting_during_dispute",
          stripeSubscriptionId: "sub_1",
          userId: "user-1",
          detail: expect.stringContaining("Arrêter ses relances"),
        }),
      ]);
    }
    expect(EXPECTED_BILLING_DISCREPANCY_KINDS.has("stripe_invoice_collecting_during_dispute")).toBe(
      false,
    );
  });

  it("facture relancée hors suspension de litige : rien à signaler", () => {
    // Abonnement non suspendu (impayé ordinaire), suspendu à la main, terminé, ou introuvable.
    expect(compareInvoices([lifted({ status: "past_due" })], [collecting()])).toEqual([]);
    expect(
      compareInvoices([pausedForDispute({ metadata: { user_id: "user-1" } })], [collecting()]),
    ).toEqual([]);
    expect(compareInvoices([pausedForDispute({ status: "canceled" })], [collecting()])).toEqual([]);
    expect(compareInvoices([], [collecting()])).toEqual([]);
    // Facture retenue à la main, sans notre repère : ni retenue pour un litige, ni relancée.
    expect(
      compareInvoices(
        [pausedForDispute()],
        [invoice({ heldForDispute: false, collecting: false })],
      ),
    ).toEqual([]);
  });
});

describe("rapprochement des achats à l'unité", () => {
  const purchase = (overrides: Record<string, unknown> = {}) => ({
    id: "purchase-1",
    user_id: "user-1",
    checkout_session_id: "cs_1",
    state: "paid",
    deducted_checkout_session_id: null,
    paid_after_detachment: false,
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

  it("reconnaît l'achat d'un compte supprimé, détaché, et signale son inversion sans compte", () => {
    expect(
      compareSaleUnlockPurchases({
        paidSessions: [{ id: "cs_1", userId: "user-1" }],
        purchases: [
          purchase({ user_id: null, state: "refunded", deducted_checkout_session_id: "cs_sub" }),
        ],
        now: NOW,
      }),
    ).toMatchObject([{ kind: "sale_unlock_deducted_then_refunded", userId: null }]);
  });

  it("signale un achat payé après la suppression du compte jusqu'à son remboursement, sans conseiller un rejeu", () => {
    const late = purchase({
      user_id: null,
      paid_after_detachment: true,
      updated_at: beforeNow(90 * DAY_MS),
    });
    const compare = (item: ReturnType<typeof purchase>) =>
      compareSaleUnlockPurchases({
        paidSessions: [{ id: "cs_1", userId: "user-1" }],
        purchases: [item],
        now: NOW,
      });

    const [discrepancy, ...others] = compare(late);
    expect(others).toEqual([]);
    expect(discrepancy).toMatchObject({
      kind: "sale_unlock_paid_after_account_deletion",
      stripeCheckoutSessionId: "cs_1",
      userId: null,
    });
    expect(discrepancy!.detail).toContain("à rembourser");
    expect(discrepancy!.detail).not.toMatch(/rejouer|user-1/);
    expect(compare({ ...late, state: "refunded" })).toEqual([]);
    // Crédit d'un compte supprimé ensuite : payé avant, rien à signaler.
    expect(compare({ ...late, paid_after_detachment: false })).toEqual([]);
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

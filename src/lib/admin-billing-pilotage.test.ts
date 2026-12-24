import { AdminRequiredError, ServiceUnavailableError } from "@/lib/api-errors";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MASKED_COUNT, PILOTAGE_MASK_BELOW, maskLinkedCounts } from "@/lib/pilotage-masking";
import { leaks, random, smallCount } from "@/test/pilotage-reconstruction";

const mocks = vi.hoisted(() => ({ requireAuth: vi.fn(), rpc: vi.fn() }));
vi.mock("@/integrations/supabase/auth-middleware", () => ({
  requireSupabaseAuthContext: mocks.requireAuth,
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: { rpc: mocks.rpc },
}));

import {
  BILLING_SUBSCRIPTION_GROUPS,
  BILLING_WINDOW_GROUPS,
  getAdminBillingPilotage,
  parseBillingPilotage,
  unavailableBillingPilotage,
} from "./admin-billing-pilotage";

/** Les 30 derniers jours de la réponse SQL ; les valeurs non précisées valent 20. */
function rawWindow(overrides: Record<string, number> = {}) {
  return {
    purchases_started: 70,
    purchases_paid: 40,
    purchases_paid_unlocked: 25,
    purchases_paid_credit: 15,
    purchases_refunded: 6,
    purchases_disputed: 5,
    purchases_dispute_lost: 7,
    unlocks_free: 20,
    unlocks_credit: 20,
    subscriptions_started: 20,
    cancellations_requested: 20,
    ...overrides,
  };
}

const rawSubscriptions = {
  active: 30,
  cancel_scheduled: 6,
  past_due: 5,
  paused: 5,
  trialing: 0,
  manual_grants: 8,
};

const raw = { last_30_days: rawWindow(), subscriptions: rawSubscriptions };

/** Toutes les valeurs d'une réponse lue, fenêtre et abonnements. */
function allValues(billing: ReturnType<typeof parseBillingPilotage>) {
  return [...Object.values(billing.last30Days), ...Object.values(billing.subscriptions)];
}

beforeEach(() => {
  vi.resetAllMocks();
});

describe("parseBillingPilotage", () => {
  it("reads the last 30 days and the subscriptions now, in camelCase", () => {
    const billing = parseBillingPilotage(raw);
    expect(billing.last30Days).toEqual({
      purchasesStarted: 70,
      purchasesPaid: 40,
      purchasesPaidUnlocked: 25,
      purchasesPaidCredit: 15,
      purchasesRefunded: 6,
      purchasesDisputed: 5,
      purchasesDisputeLost: 7,
      unlocksFree: 20,
      unlocksCredit: 20,
      subscriptionsStarted: 20,
      cancellationsRequested: 20,
    });
    expect(billing.subscriptions).toEqual({
      active: 30,
      cancelScheduled: 6,
      pastDue: 5,
      paused: 5,
      trialing: MASKED_COUNT,
      manualGrants: 8,
    });
  });

  it("returns one window only, the last 30 days: no other one to set against it", () => {
    expect(Object.keys(parseBillingPilotage(raw))).toEqual(["last30Days", "subscriptions"]);
    const twoWindows = {
      windows: [
        { days: 7, ...rawWindow() },
        { days: 30, ...rawWindow() },
      ],
      subscriptions: rawSubscriptions,
    };
    expect(() => parseBillingPilotage(twoWindows)).toThrow();
  });

  it("rejects an incomplete or malformed answer instead of guessing", () => {
    expect(() => parseBillingPilotage({ subscriptions: rawSubscriptions })).toThrow(
      ServiceUnavailableError,
    );
    expect(() =>
      parseBillingPilotage({ ...raw, subscriptions: { ...rawSubscriptions, active: 2.5 } }),
    ).toThrow();
    expect(() =>
      parseBillingPilotage({ ...raw, subscriptions: { ...rawSubscriptions, active: -1 } }),
    ).toThrow();
    const { purchases_paid: _paid, ...withoutPaid } = rawWindow();
    expect(() => parseBillingPilotage({ ...raw, last_30_days: withoutPaid })).toThrow();
  });

  it("never returns a value from 0 to 4, the trial included", () => {
    const small = Object.fromEntries(Object.keys(rawWindow()).map((key) => [key, 3]));
    const billing = parseBillingPilotage({
      last_30_days: small,
      subscriptions: { ...rawSubscriptions, trialing: 4, past_due: 0 },
    });
    const values = allValues(billing);
    expect(values.filter((value) => value === MASKED_COUNT).length).toBeGreaterThan(10);
    expect(values.some((value) => typeof value === "number" && value < PILOTAGE_MASK_BELOW)).toBe(
      false,
    );
    expect(billing.subscriptions.trialing).toBe(MASKED_COUNT);
  });

  it("masks a second value where the masked one would come back by difference", () => {
    // 30 payés = 27 en vente débloquée + 3 en crédit ; 20 gratuits face à 2 par crédit.
    const paid = parseBillingPilotage({
      last_30_days: rawWindow({
        purchases_paid: 30,
        purchases_paid_unlocked: 27,
        purchases_paid_credit: 3,
        unlocks_free: 20,
        unlocks_credit: 2,
      }),
      subscriptions: { ...rawSubscriptions, active: 25, cancel_scheduled: 2 },
    });
    expect(paid.last30Days).toMatchObject({
      purchasesPaid: 30,
      purchasesPaidUnlocked: MASKED_COUNT,
      purchasesPaidCredit: MASKED_COUNT,
      unlocksFree: MASKED_COUNT,
      unlocksCredit: MASKED_COUNT,
    });
    // Un sous-ensemble masqué ne se retrouve pas à partir du seul total : 25 actifs restent visibles.
    expect(paid.subscriptions).toMatchObject({ active: 25, cancelScheduled: MASKED_COUNT });

    // 12 démarrés pour 9 payés et aucun remboursé, contesté ni perdu.
    const started = parseBillingPilotage({
      last_30_days: rawWindow({
        purchases_started: 12,
        purchases_paid: 9,
        purchases_paid_unlocked: 5,
        purchases_paid_credit: 4,
        purchases_refunded: 0,
        purchases_disputed: 0,
        purchases_dispute_lost: 0,
      }),
      subscriptions: rawSubscriptions,
    });
    expect(started.last30Days).toMatchObject({
      purchasesStarted: MASKED_COUNT,
      purchasesPaid: 9,
      purchasesPaidUnlocked: MASKED_COUNT,
      purchasesPaidCredit: MASKED_COUNT,
    });
  });
});

/** Ce qui se passe en 30 jours ; la base en tire ses compteurs (`rawWindowFrom`). */
type WindowEvents = Record<
  | "unlocked"
  | "credit"
  | "refunded"
  | "disputed"
  | "lost"
  | "abandoned"
  | "free"
  | "creditUnlocks"
  | "subscriptionsStarted"
  | "cancellationsRequested",
  number
>;

function drawEvents(next: () => number): WindowEvents {
  return {
    unlocked: smallCount(next),
    credit: smallCount(next),
    refunded: smallCount(next),
    disputed: smallCount(next),
    lost: smallCount(next),
    abandoned: next() < 0.4 ? 0 : smallCount(next),
    free: smallCount(next),
    creditUnlocks: smallCount(next),
    subscriptionsStarted: smallCount(next),
    cancellationsRequested: smallCount(next),
  };
}

/** Les compteurs de `admin_pilotage_billing` pour ces événements, avec les mêmes relations que le SQL. */
function rawWindowFrom(events: WindowEvents) {
  const paid = events.unlocked + events.credit;
  return {
    purchases_started: paid + events.refunded + events.disputed + events.lost + events.abandoned,
    purchases_paid: paid,
    purchases_paid_unlocked: events.unlocked,
    purchases_paid_credit: events.credit,
    purchases_refunded: events.refunded,
    purchases_disputed: events.disputed,
    purchases_dispute_lost: events.lost,
    unlocks_free: events.free,
    unlocks_credit: events.creditUnlocks,
    subscriptions_started: events.subscriptionsStarted,
    cancellations_requested: events.cancellationsRequested,
  };
}

/**
 * Abonnements à l'instant, tirés comme la base les compte : l'accès ouvert regroupe les actifs, l'essai
 * en cours et l'impayé dans son délai de grâce ; les résiliations programmées sont parmi eux.
 */
function drawSubscriptions(next: () => number) {
  const trialWithAccess = next() < 0.8 ? 0 : smallCount(next);
  const dueInGrace = smallCount(next);
  const withAccess = smallCount(next) + trialWithAccess + dueInGrace;
  return {
    active: withAccess,
    cancel_scheduled: Math.floor(next() * (withAccess + 1)),
    past_due: dueInGrace + smallCount(next),
    paused: smallCount(next),
    trialing: trialWithAccess,
    manual_grants: smallCount(next),
  };
}

describe("reconstruction attempt on the billing card", () => {
  it("finds no number from 1 to 4 on 5 000 data sets drawn like the database counts them", () => {
    const next = random(68);
    let maskedSeen = 0;
    for (let run = 0; run < 5_000; run += 1) {
      const events = drawEvents(next);
      const subscriptions = drawSubscriptions(next);
      const billing = parseBillingPilotage({ last_30_days: rawWindowFrom(events), subscriptions });
      // La ligne « Déblocages gratuits ou par crédit » du tableau sur 30 jours, renvoyée exacte par une
      // autre carte.
      const existingLine = events.free + events.creditUnlocks;
      expect(
        leaks(BILLING_WINDOW_GROUPS, billing.last30Days, existingLine),
        JSON.stringify(events),
      ).toEqual([]);
      for (const [key, value] of Object.entries(billing.last30Days)) {
        if (value === MASKED_COUNT) maskedSeen += 1;
        else expect(value, key).toBeGreaterThanOrEqual(PILOTAGE_MASK_BELOW);
      }
      expect(
        leaks(BILLING_SUBSCRIPTION_GROUPS, billing.subscriptions, null),
        JSON.stringify(subscriptions),
      ).toEqual([]);
    }
    expect(maskedSeen).toBeGreaterThan(10_000);
  });

  it("masks what an inclusion leaves aside when it is from 1 to 4, and keeps a total that hides nothing", () => {
    // 9 actifs dont 5 à résiliation programmée : 4 actifs sans résiliation se liraient par différence.
    const { subscriptions } = parseBillingPilotage({
      ...raw,
      subscriptions: { ...rawSubscriptions, active: 9, cancel_scheduled: 5 },
    });
    expect(subscriptions).toMatchObject({ active: MASKED_COUNT, cancelScheduled: 5 });
    expect(leaks(BILLING_SUBSCRIPTION_GROUPS, subscriptions, null)).toEqual([]);

    const last30Days = (overrides: Record<string, number>) => {
      const returned = parseBillingPilotage({
        last_30_days: rawWindow(overrides),
        subscriptions: rawSubscriptions,
      }).last30Days;
      // Gratuits et par crédit valent 20 chacun dans `rawWindow` : la ligne du tableau vaut 40.
      expect(leaks(BILLING_WINDOW_GROUPS, returned, 40)).toEqual([]);
      return returned;
    };
    // 27 démarrés pour 10 payés, 5 remboursés, 5 contestés et 5 perdus : 2 abandons se liraient.
    expect(
      last30Days({
        purchases_started: 27,
        purchases_paid: 10,
        purchases_paid_unlocked: 5,
        purchases_paid_credit: 5,
        purchases_refunded: 5,
        purchases_disputed: 5,
        purchases_dispute_lost: 5,
      }).purchasesStarted,
    ).toBe(MASKED_COUNT);
    // 12 démarrés, 9 payés, aucun remboursé, contesté ni perdu.
    expect(
      last30Days({
        purchases_started: 12,
        purchases_paid: 9,
        purchases_paid_unlocked: 5,
        purchases_paid_credit: 4,
        purchases_refunded: 0,
        purchases_disputed: 0,
        purchases_dispute_lost: 0,
      }),
    ).toMatchObject({ purchasesStarted: MASKED_COUNT, purchasesRefunded: MASKED_COUNT });
    // 25 démarrés pour 10 + 5 + 5 + 5 : aucun abandon, rien de caché, le total reste visible.
    expect(
      last30Days({
        purchases_started: 25,
        purchases_paid: 10,
        purchases_paid_unlocked: 5,
        purchases_paid_credit: 5,
        purchases_refunded: 5,
        purchases_disputed: 5,
        purchases_dispute_lost: 5,
      }).purchasesStarted,
    ).toBe(25);
  });

  it("finds neither part of 10 paid purchases split 4 and 6, both masked", () => {
    // Contre-exemple de la relecture, ramené à la seule fenêtre : sans fenêtre de 7 jours à confronter,
    // 10 payés et deux parts masquées laissent 0 + 10, 1 + 9, …, 10 + 0 tous possibles.
    const { last30Days: returned } = parseBillingPilotage({
      last_30_days: rawWindow({
        purchases_paid: 10,
        purchases_paid_unlocked: 4,
        purchases_paid_credit: 6,
      }),
      subscriptions: rawSubscriptions,
    });
    expect(returned).toMatchObject({
      purchasesPaid: 10,
      purchasesPaidUnlocked: MASKED_COUNT,
      purchasesPaidCredit: MASKED_COUNT,
    });
    expect(leaks(BILLING_WINDOW_GROUPS, returned, 40)).toEqual([]);
  });

  it("does find a number from 1 to 4 when only the values from 0 to 4 are masked: the attack is not blind", () => {
    const counts = {
      purchasesStarted: 50,
      purchasesPaid: 30,
      purchasesPaidUnlocked: 27,
      purchasesPaidCredit: 3,
      purchasesRefunded: 5,
      purchasesDisputed: 5,
      purchasesDisputeLost: 5,
      unlocksFree: 20,
      unlocksCredit: 20,
      subscriptionsStarted: 20,
      cancellationsRequested: 20,
    };
    // 30 payés = 27 + masqué : 3 crédits.
    expect(leaks(BILLING_WINDOW_GROUPS, maskLinkedCounts(counts, []), 40)).toEqual([
      "purchasesPaidCredit",
    ]);
    // 49 démarrés pour 32 payés, 5 remboursés, 5 contestés et 5 perdus : 2 abandons, non renvoyés.
    const abandoned = {
      ...counts,
      purchasesStarted: 49,
      purchasesPaid: 32,
      purchasesPaidCredit: 5,
    };
    expect(leaks(BILLING_WINDOW_GROUPS, maskLinkedCounts(abandoned, []), 40)).toEqual([
      "rest:purchasesStarted",
    ]);
    // 9 actifs dont 5 à résiliation programmée : 4 sans.
    const subscriptions = {
      active: 9,
      cancelScheduled: 5,
      pastDue: 5,
      paused: 5,
      trialing: 5,
      manualGrants: 5,
    };
    expect(leaks(BILLING_SUBSCRIPTION_GROUPS, maskLinkedCounts(subscriptions, []), null)).toEqual([
      "rest:active",
    ]);
  });
});

describe("unavailableBillingPilotage", () => {
  it("says « non mesuré » for every figure, never zero", () => {
    const unavailable = unavailableBillingPilotage();
    expect(new Set(allValues(unavailable))).toEqual(new Set([null]));
    expect(Object.keys(unavailable.last30Days)).toEqual(
      Object.keys(parseBillingPilotage(raw).last30Days),
    );
  });
});

describe("getAdminBillingPilotage", () => {
  it("refuses a non-administrator without reading anything", async () => {
    mocks.requireAuth.mockResolvedValue({ isAdmin: false });
    await expect(getAdminBillingPilotage("token")).rejects.toThrow(AdminRequiredError);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("reads the indicators with the service client and masks them", async () => {
    mocks.requireAuth.mockResolvedValue({ isAdmin: true });
    mocks.rpc.mockResolvedValue({ data: raw, error: null });
    const now = new Date("2026-11-10T12:00:00Z");
    const billing = await getAdminBillingPilotage("token", now);
    expect(mocks.rpc).toHaveBeenCalledWith("admin_pilotage_billing", { p_now: now.toISOString() });
    expect(billing.last30Days.purchasesPaid).toBe(40);
    expect(billing.subscriptions.trialing).toBe(MASKED_COUNT);
  });

  it("rethrows a missing function or a failed read: the route says « non mesuré »", async () => {
    mocks.requireAuth.mockResolvedValue({ isAdmin: true });
    mocks.rpc.mockResolvedValue({ data: null, error: { code: "PGRST202" } });
    await expect(getAdminBillingPilotage("token")).rejects.toMatchObject({ code: "PGRST202" });
    mocks.rpc.mockResolvedValue({ data: { last_30_days: {} }, error: null });
    await expect(getAdminBillingPilotage("token")).rejects.toThrow();
  });
});

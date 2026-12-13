import { AdminRequiredError } from "@/lib/api-errors";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MASKED_COUNT, PILOTAGE_MASK_BELOW, type LinkedGroup } from "@/lib/pilotage-masking";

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

/** Une fenêtre de la réponse SQL ; les valeurs non précisées valent 20. */
function rawWindow(days: 7 | 30, overrides: Record<string, number> = {}) {
  return {
    days,
    purchases_started: 60,
    purchases_paid: 40,
    purchases_paid_unlocked: 25,
    purchases_paid_credit: 15,
    purchases_refunded: 6,
    purchases_disputed: 5,
    purchases_dispute_lost: 7,
    unlocks_free: 20,
    unlocks_purchase: 20,
    unlocks_credit: 20,
    subscriptions_started: 20,
    subscriptions_ended: 20,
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

const raw = { windows: [rawWindow(7), rawWindow(30)], subscriptions: rawSubscriptions };

/** Toutes les valeurs d'une réponse lue, fenêtres et abonnements. */
function allValues(billing: ReturnType<typeof parseBillingPilotage>) {
  return [
    ...billing.windows.flatMap(({ days: _days, ...counts }) => Object.values(counts)),
    ...Object.values(billing.subscriptions),
  ];
}

beforeEach(() => {
  vi.resetAllMocks();
});

describe("parseBillingPilotage", () => {
  it("reads the 7 and 30 day windows and the subscriptions now, in camelCase", () => {
    const billing = parseBillingPilotage(raw);
    expect(billing.windows.map((window) => window.days)).toEqual([7, 30]);
    expect(billing.windows[0]).toEqual({
      days: 7,
      purchasesStarted: 60,
      purchasesPaid: 40,
      purchasesPaidUnlocked: 25,
      purchasesPaidCredit: 15,
      purchasesRefunded: 6,
      purchasesDisputed: 5,
      purchasesDisputeLost: 7,
      unlocksFree: 20,
      unlocksPurchase: 20,
      unlocksCredit: 20,
      subscriptionsStarted: 20,
      subscriptionsEnded: 20,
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

  it("rejects an incomplete or malformed answer instead of guessing", () => {
    expect(() => parseBillingPilotage({ ...raw, windows: [rawWindow(7)] })).toThrow();
    expect(() =>
      parseBillingPilotage({ ...raw, subscriptions: { ...rawSubscriptions, active: 2.5 } }),
    ).toThrow();
    expect(() =>
      parseBillingPilotage({ ...raw, subscriptions: { ...rawSubscriptions, active: -1 } }),
    ).toThrow();
    const { purchases_paid: _paid, ...withoutPaid } = rawWindow(7);
    expect(() => parseBillingPilotage({ ...raw, windows: [withoutPaid, rawWindow(30)] })).toThrow();
  });

  it("never returns a value from 0 to 4, the trial included", () => {
    const small = Object.fromEntries(
      Object.entries(rawWindow(7)).map(([key, value]) => [key, key === "days" ? value : 3]),
    );
    const billing = parseBillingPilotage({
      windows: [small, { ...small, days: 30 }],
      subscriptions: { ...rawSubscriptions, trialing: 4, past_due: 0 },
    });
    const values = allValues(billing);
    expect(values.filter((value) => value === MASKED_COUNT).length).toBeGreaterThan(20);
    expect(values.some((value) => typeof value === "number" && value < PILOTAGE_MASK_BELOW)).toBe(
      false,
    );
    expect(billing.subscriptions.trialing).toBe(MASKED_COUNT);
  });

  it("masks the 7 and 30 day windows each on its own", () => {
    const billing = parseBillingPilotage({
      windows: [rawWindow(7, { purchases_refunded: 2 }), rawWindow(30, { purchases_refunded: 9 })],
      subscriptions: rawSubscriptions,
    });
    expect(billing.windows[0].purchasesRefunded).toBe(MASKED_COUNT);
    expect(billing.windows[1].purchasesRefunded).toBe(9);
  });

  it("masks a second value where the masked one would come back by difference", () => {
    const billing = parseBillingPilotage({
      windows: [
        // 30 payés = 27 en vente débloquée + 3 en crédit ; 20 gratuits face à 2 par crédit ;
        // 12 démarrés pour 9 payés et aucun remboursé, contesté ni perdu.
        rawWindow(7, {
          purchases_paid: 30,
          purchases_paid_unlocked: 27,
          purchases_paid_credit: 3,
          unlocks_free: 20,
          unlocks_credit: 2,
        }),
        rawWindow(30, {
          purchases_started: 12,
          purchases_paid: 9,
          purchases_paid_unlocked: 5,
          purchases_paid_credit: 4,
          purchases_refunded: 0,
          purchases_disputed: 0,
          purchases_dispute_lost: 0,
        }),
      ],
      subscriptions: { ...rawSubscriptions, active: 25, cancel_scheduled: 2 },
    });
    const [week, month] = billing.windows;
    expect(week).toMatchObject({
      purchasesPaid: 30,
      purchasesPaidUnlocked: MASKED_COUNT,
      purchasesPaidCredit: MASKED_COUNT,
      unlocksFree: MASKED_COUNT,
      unlocksCredit: MASKED_COUNT,
    });
    expect(month).toMatchObject({
      purchasesStarted: MASKED_COUNT,
      purchasesPaid: 9,
      purchasesPaidUnlocked: MASKED_COUNT,
      purchasesPaidCredit: MASKED_COUNT,
    });
    // Un sous-ensemble masqué ne se retrouve pas à partir du seul total : 25 actifs restent visibles.
    expect(billing.subscriptions).toMatchObject({ active: 25, cancelScheduled: MASKED_COUNT });
  });
});

/**
 * Tentative de reconstitution : l'attaquant connaît les liens entre les valeurs (sommes exactes,
 * inclusions avec un reste inconnu positif ou nul) et les valeurs renvoyées. Il retrouve une valeur
 * masquée si le système d'équations la fixe (addition et soustraction), ou si une équation n'a que des
 * inconnues positives ou nulles de même signe pour une somme nulle (toutes valent 0).
 */
type Row = { coefficients: Map<string, number>; constant: number };

function equations<K extends string>(
  groups: readonly LinkedGroup<K>[],
  known: Record<string, number | typeof MASKED_COUNT | null>,
  external: Record<number, number>,
): Row[] {
  return groups.map((group, index) => {
    // total - somme des parts (- reste d'une inclusion) = 0, valeurs connues passées à droite.
    const terms: Array<[string, number]> = [
      ...group.parts.map((part): [string, number] => [part, -1]),
      ...(group.exact ? [] : [[`rest:${index}`, -1] as [string, number]]),
    ];
    let constant = group.total == null ? -external[index] : 0;
    if (group.total != null) terms.push([group.total, 1]);
    const coefficients = new Map<string, number>();
    for (const [key, coefficient] of terms) {
      const value = known[key];
      if (typeof value === "number") constant -= coefficient * value;
      else coefficients.set(key, (coefficients.get(key) ?? 0) + coefficient);
    }
    return { coefficients, constant };
  });
}

/** Réduction de Gauss-Jordan sur des coefficients entiers petits (tolérance pour les flottants). */
function reduce(rows: Row[]): Row[] {
  const reduced = rows.map((row) => ({
    coefficients: new Map(row.coefficients),
    constant: row.constant,
  }));
  const variables = [...new Set(rows.flatMap((row) => [...row.coefficients.keys()]))];
  let pivotRow = 0;
  for (const variable of variables) {
    const index = reduced.findIndex(
      (row, position) =>
        position >= pivotRow && Math.abs(row.coefficients.get(variable) ?? 0) > 1e-9,
    );
    if (index < 0) continue;
    [reduced[pivotRow], reduced[index]] = [reduced[index], reduced[pivotRow]];
    const pivot = reduced[pivotRow];
    const factor = pivot.coefficients.get(variable)!;
    for (const [key, value] of pivot.coefficients) pivot.coefficients.set(key, value / factor);
    pivot.constant /= factor;
    reduced.forEach((row, position) => {
      const coefficient = row.coefficients.get(variable) ?? 0;
      if (position === pivotRow || Math.abs(coefficient) < 1e-9) return;
      for (const [key, value] of pivot.coefficients) {
        row.coefficients.set(key, (row.coefficients.get(key) ?? 0) - coefficient * value);
      }
      row.constant -= coefficient * pivot.constant;
    });
    pivotRow += 1;
  }
  return reduced;
}

function recovered(rows: Row[]): Set<string> {
  const found = new Set<string>();
  for (const row of [...rows, ...reduce(rows)]) {
    const unknown = [...row.coefficients].filter(([, value]) => Math.abs(value) > 1e-9);
    if (unknown.length === 1) found.add(unknown[0][0]);
    const sameSign =
      unknown.every(([, value]) => value > 0) || unknown.every(([, value]) => value < 0);
    if (unknown.length > 1 && sameSign && Math.abs(row.constant) < 1e-9) {
      for (const [key] of unknown) found.add(key);
    }
  }
  return new Set([...found].filter((key) => !key.startsWith("rest:")));
}

/** Générateur pseudo-aléatoire reproductible (mulberry32). */
function random(seed: number) {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

/** Beaucoup de petits nombres et de zéros, quelques grands : le cas des premiers mois. */
function smallCount(next: () => number): number {
  const draw = next();
  if (draw < 0.3) return 0;
  if (draw < 0.6) return 1 + Math.floor(next() * 4);
  if (draw < 0.85) return 5 + Math.floor(next() * 8);
  return 13 + Math.floor(next() * 40);
}

describe("reconstruction attempt on the billing card", () => {
  it("finds no masked value from the returned ones, on 5 000 varied data sets", () => {
    const next = random(68);
    let maskedSeen = 0;
    for (let run = 0; run < 5_000; run += 1) {
      const unlocked = smallCount(next);
      const credit = smallCount(next);
      const reversed = [smallCount(next), smallCount(next), smallCount(next)];
      const abandoned = next() < 0.4 ? 0 : smallCount(next);
      const free = smallCount(next);
      const creditUnlocks = smallCount(next);
      const values = {
        purchasesPaidUnlocked: unlocked,
        purchasesPaidCredit: credit,
        purchasesPaid: unlocked + credit,
        purchasesRefunded: reversed[0],
        purchasesDisputed: reversed[1],
        purchasesDisputeLost: reversed[2],
        purchasesStarted: unlocked + credit + reversed[0] + reversed[1] + reversed[2] + abandoned,
        unlocksFree: free,
        unlocksPurchase: smallCount(next),
        unlocksCredit: creditUnlocks,
        subscriptionsStarted: smallCount(next),
        subscriptionsEnded: smallCount(next),
      };
      // La ligne « Déblocages gratuits ou par crédit » du tableau, renvoyée exacte par une autre carte.
      const existingLine = free + creditUnlocks;
      const window = parseBillingPilotage({
        windows: [7, 30].map((days) => ({
          days,
          purchases_started: values.purchasesStarted,
          purchases_paid: values.purchasesPaid,
          purchases_paid_unlocked: values.purchasesPaidUnlocked,
          purchases_paid_credit: values.purchasesPaidCredit,
          purchases_refunded: values.purchasesRefunded,
          purchases_disputed: values.purchasesDisputed,
          purchases_dispute_lost: values.purchasesDisputeLost,
          unlocks_free: values.unlocksFree,
          unlocks_purchase: values.unlocksPurchase,
          unlocks_credit: values.unlocksCredit,
          subscriptions_started: values.subscriptionsStarted,
          subscriptions_ended: values.subscriptionsEnded,
        })),
        subscriptions: rawSubscriptions,
      }).windows[0];
      const { days: _days, ...returned } = window;
      const externalIndex = BILLING_WINDOW_GROUPS.findIndex((group) => group.total == null);
      const found = recovered(
        equations(BILLING_WINDOW_GROUPS, returned, { [externalIndex]: existingLine }),
      );
      // Seule fuite admise : la ligne existante, déjà renvoyée exacte, vaut elle-même moins de 5.
      if (existingLine < PILOTAGE_MASK_BELOW) {
        found.delete("unlocksFree");
        found.delete("unlocksCredit");
      }
      expect([...found], JSON.stringify(values)).toEqual([]);
      for (const [key, value] of Object.entries(returned)) {
        if (value === MASKED_COUNT) maskedSeen += 1;
        else expect(value, key).toBeGreaterThanOrEqual(PILOTAGE_MASK_BELOW);
      }
    }
    expect(maskedSeen).toBeGreaterThan(10_000);
  });

  it("finds no masked subscription count either", () => {
    for (let active = 0; active <= 30; active += 1) {
      for (let cancelScheduled = 0; cancelScheduled <= active; cancelScheduled += 1) {
        const { subscriptions } = parseBillingPilotage({
          ...raw,
          subscriptions: { ...rawSubscriptions, active, cancel_scheduled: cancelScheduled },
        });
        expect([...recovered(equations(BILLING_SUBSCRIPTION_GROUPS, subscriptions, {}))]).toEqual(
          [],
        );
      }
    }
  });

  it("does find a masked value without the secondary mask: the attack is not blind", () => {
    // Masquage des seuls 0 à 4 : 30 payés = 27 + masqué redonne 3.
    const primaryOnly = {
      purchasesPaid: 30,
      purchasesPaidUnlocked: 27,
      purchasesPaidCredit: MASKED_COUNT,
    } as Record<string, number | typeof MASKED_COUNT>;
    expect([...recovered(equations(BILLING_WINDOW_GROUPS.slice(0, 1), primaryOnly, {}))]).toEqual([
      "purchasesPaidCredit",
    ]);
    // 9 démarrés, 9 payés : remboursés, contestés et perdus masqués valent forcément 0.
    const pinned = {
      purchasesStarted: 9,
      purchasesPaid: 9,
      purchasesRefunded: MASKED_COUNT,
      purchasesDisputed: MASKED_COUNT,
      purchasesDisputeLost: MASKED_COUNT,
    } as Record<string, number | typeof MASKED_COUNT>;
    expect([...recovered(equations(BILLING_WINDOW_GROUPS.slice(2), pinned, {}))].sort()).toEqual([
      "purchasesDisputeLost",
      "purchasesDisputed",
      "purchasesRefunded",
    ]);
  });
});

describe("unavailableBillingPilotage", () => {
  it("says « non mesuré » for every figure, never zero", () => {
    const unavailable = unavailableBillingPilotage();
    expect(unavailable.windows.map((window) => window.days)).toEqual([7, 30]);
    expect(new Set(allValues(unavailable))).toEqual(new Set([null]));
    expect(Object.keys(unavailable.windows[0])).toEqual(
      Object.keys(parseBillingPilotage(raw).windows[0]),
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
    expect(billing.windows[1].purchasesPaid).toBe(40);
    expect(billing.subscriptions.trialing).toBe(MASKED_COUNT);
  });

  it("rethrows a missing function or a failed read: the route says « non mesuré »", async () => {
    mocks.requireAuth.mockResolvedValue({ isAdmin: true });
    mocks.rpc.mockResolvedValue({ data: null, error: { code: "PGRST202" } });
    await expect(getAdminBillingPilotage("token")).rejects.toMatchObject({ code: "PGRST202" });
    mocks.rpc.mockResolvedValue({ data: { windows: [] }, error: null });
    await expect(getAdminBillingPilotage("token")).rejects.toThrow();
  });
});

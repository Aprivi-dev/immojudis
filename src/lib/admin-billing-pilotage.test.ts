import { AdminRequiredError } from "@/lib/api-errors";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  MASKED_COUNT,
  PILOTAGE_MASK_BELOW,
  maskLinkedCounts,
  type LinkedGroup,
} from "@/lib/pilotage-masking";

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
    expect(() => parseBillingPilotage({ subscriptions: rawSubscriptions })).toThrow();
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

/**
 * Tentative de reconstitution. L'attaquant connaît les liens entre les valeurs (sommes exactes, inclusions
 * dont le reste, non renvoyé, est positif ou nul, ligne exacte d'une autre carte) et les valeurs renvoyées.
 * Il sait qu'une valeur masquée en premier vaut de 0 à 4 et qu'une valeur masquée en second vaut 5 ou plus,
 * sans savoir laquelle est laquelle : il essaie les deux pour chacune, sauf les combinaisons impossibles
 * (une valeur n'est masquée en second que si une autre du même groupe l'a été en premier, ou, pour le
 * total d'une inclusion, à cause du reste non renvoyé), resserre les bornes des inconnues par les
 * équations et garde l'union de ce qui reste possible. Deux groupes partagent au plus une valeur et ne
 * forment pas de cycle : ce resserrement donne alors exactement les valeurs possibles. Une fuite est une
 * valeur masquée, ou un reste, dont la seule valeur possible va de 1 à 4.
 */
type Returned = Record<string, number | typeof MASKED_COUNT | null>;
type Equation = { terms: Array<[string, 1 | -1]>; constant: number };
type Bounds = Map<string, [number, number]>;

/** Une équation par groupe : total - parts (- reste) = 0, ou parts = la ligne exacte d'une autre carte. */
function equations<K extends string>(
  groups: readonly LinkedGroup<K>[],
  returned: Returned,
  external: number | null,
): Equation[] {
  return groups.map((group) => {
    if (group.total == null && external == null) throw new Error("external line missing");
    const all: Array<[string, 1 | -1]> = [
      ...group.parts.map((part): [string, 1 | -1] => [part, -1]),
      ...(group.exact ? [] : [[`rest:${group.total}`, -1] as [string, 1 | -1]]),
      ...(group.total == null ? [] : [[group.total, 1] as [string, 1 | -1]]),
    ];
    let constant = group.total == null ? -external! : 0;
    const terms: Array<[string, 1 | -1]> = [];
    for (const [key, coefficient] of all) {
      const value = returned[key];
      if (typeof value === "number") constant -= coefficient * value;
      else terms.push([key, coefficient]);
    }
    return { terms, constant };
  });
}

/** Resserre les bornes jusqu'à ce que plus rien ne change ; `null` si elles se contredisent. */
function tighten(system: Equation[], start: Bounds): Bounds | null {
  const bounds = new Map(start);
  for (let pass = 0; pass < 1_000; pass += 1) {
    let changed = false;
    for (const { terms, constant } of system) {
      if (terms.length === 0 && constant !== 0) return null;
      for (const [key, coefficient] of terms) {
        // coefficient × key = constant - les autres termes.
        let low = constant;
        let high = constant;
        for (const [other, sign] of terms) {
          if (other === key) continue;
          const [otherLow, otherHigh] = bounds.get(other)!;
          low -= sign > 0 ? otherHigh : -otherLow;
          high -= sign > 0 ? otherLow : -otherHigh;
        }
        const [keyLow, keyHigh] = bounds.get(key)!;
        const next: [number, number] =
          coefficient > 0
            ? [Math.max(keyLow, low), Math.min(keyHigh, high)]
            : [Math.max(keyLow, -high), Math.min(keyHigh, -low)];
        if (next[0] > next[1]) return null;
        if (next[0] !== keyLow || next[1] !== keyHigh) {
          bounds.set(key, next);
          changed = true;
        }
      }
    }
    if (!changed) return bounds;
  }
  throw new Error("bounds did not settle");
}

/** Les équations regroupées par inconnues partagées : chaque paquet s'essaie à part. */
function components(system: Equation[]): Equation[][] {
  const packs: Array<{ keys: Set<string>; system: Equation[] }> = [];
  for (const equation of system) {
    const pack = { keys: new Set(equation.terms.map(([key]) => key)), system: [equation] };
    for (const other of [...packs]) {
      if (![...other.keys].some((key) => pack.keys.has(key))) continue;
      other.keys.forEach((key) => pack.keys.add(key));
      pack.system.push(...other.system);
      packs.splice(packs.indexOf(other), 1);
    }
    packs.push(pack);
  }
  return packs.map((pack) => pack.system);
}

function leaks<K extends string>(
  groups: readonly LinkedGroup<K>[],
  returned: Returned,
  external: number | null,
): string[] {
  const possible: Bounds = new Map();
  for (const system of components(equations(groups, returned, external))) {
    const keys = [...new Set(system.flatMap((equation) => equation.terms.map(([key]) => key)))];
    const masked = keys.filter((key) => !key.startsWith("rest:"));
    let feasible = 0;
    for (let classes = 0; classes < 2 ** masked.length; classes += 1) {
      const second = (key: string) => ((classes >> masked.indexOf(key)) & 1) === 1;
      const first = (key: string) => masked.includes(key) && !second(key);
      const possibleClasses = masked.every(
        (key) =>
          !second(key) ||
          groups.some((group) => {
            const members: readonly string[] =
              group.total == null ? group.parts : [...group.parts, group.total];
            if (!members.includes(key)) return false;
            if (!group.exact && group.total === key) return true;
            return members.some((other) => other !== key && first(other));
          }),
      );
      if (!possibleClasses) continue;
      const start: Bounds = new Map(
        keys.map((key): [string, [number, number]] => {
          if (key.startsWith("rest:")) return [key, [0, Infinity]];
          return [
            key,
            second(key) ? [PILOTAGE_MASK_BELOW, Infinity] : [0, PILOTAGE_MASK_BELOW - 1],
          ];
        }),
      );
      const bounds = tighten(system, start);
      if (!bounds) continue;
      feasible += 1;
      for (const [key, [low, high]] of bounds) {
        const seen = possible.get(key);
        possible.set(key, seen ? [Math.min(seen[0], low), Math.max(seen[1], high)] : [low, high]);
      }
    }
    // Les vraies valeurs sont toujours possibles : sinon, c'est le modèle de l'attaquant qui est faux.
    if (feasible === 0) throw new Error(`no possible values for ${keys.join(", ")}`);
  }
  return [...possible]
    .filter(([, [low, high]]) => low === high && low >= 1 && low < PILOTAGE_MASK_BELOW)
    .map(([key]) => key);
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

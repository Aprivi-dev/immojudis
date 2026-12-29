import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseAuthContext } from "@/integrations/supabase/auth-middleware";

const mocks = vi.hoisted(() => ({ adminRows: vi.fn() }));
vi.mock("@/lib/sale-unlocks.server", () => ({ hasUnlockedSale: vi.fn() }));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    from(table: string) {
      const query = {
        select: () => query,
        eq: () => query,
        maybeSingle: async () => ({ data: mocks.adminRows(table), error: null }),
      };
      return query;
    },
  },
}));

import {
  hasStandingAnalysisAccess,
  PLAN_LIMITS,
  SUBSCRIPTION_DISPUTE_PAUSE_METADATA_KEY,
} from "@/lib/plans";
import { assertFeatureEntitlement, resolvePlanEntitlements } from "@/lib/entitlements.server";
import { shareOwnerKeepsSavedReports } from "@/lib/property-reports";

type Subscription = {
  plan_code: string;
  status: string;
  current_period_end: string | null;
  stripe_customer_id: string | null;
  stripe_subscription_id?: string | null;
  metadata?: Record<string, unknown>;
} | null;

function account({
  subscription = null,
  accountTier = "free",
  isAdmin = false,
  hasProfile,
}: {
  subscription?: Subscription;
  accountTier?: "free" | "premium";
  isAdmin?: boolean;
  hasProfile?: boolean;
} = {}) {
  const from = vi.fn(() => {
    const query = {
      select: () => query,
      eq: () => query,
      maybeSingle: async () => ({ data: subscription, error: null }),
    };
    return query;
  });
  return {
    userId: "user-1",
    claims: {},
    accountTier,
    userRole: isAdmin ? "admin" : "user",
    isAdmin,
    ...(hasProfile === undefined ? {} : { hasProfile }),
    supabase: { from },
  } as unknown as SupabaseAuthContext;
}

const soon = new Date(Date.now() + 20 * 86_400_000).toISOString();

describe("plan effectif d'un compte", () => {
  beforeEach(() => {
    mocks.adminRows.mockReset();
  });

  it("un compte gratuit reste Découverte : aucun marqueur, quotas gratuits", async () => {
    const plan = await resolvePlanEntitlements(account({ hasProfile: true }));

    expect(plan.plan).toBe("decouverte");
    expect(plan.hasAnalysisAccess).toBe(false);
    expect(plan).not.toHaveProperty("launchOffer");
    expect(plan.limits).toEqual(PLAN_LIMITS.decouverte);
    expect(plan.features.pdfExport).toBe("locked");
  });

  it("refuse à un compte gratuit un droit réservé à Analyse", async () => {
    await expect(
      assertFeatureEntitlement(account(), "property.pdfExport", "Export réservé."),
    ).rejects.toThrow("Export réservé.");
  });

  it("laisse un abonné, un compte premium et un administrateur à leur plan réel", async () => {
    const subscriber = await resolvePlanEntitlements(
      account({
        subscription: {
          plan_code: "analyse",
          status: "active",
          current_period_end: soon,
          stripe_customer_id: "cus_1",
        },
      }),
    );
    expect(subscriber.plan).toBe("analyse");
    expect(subscriber).not.toHaveProperty("launchOffer");
    expect(subscriber.currentPeriodEnd).toBe(soon);

    const premium = await resolvePlanEntitlements(account({ accountTier: "premium" }));
    expect(premium.plan).toBe("analyse");
    expect(premium).not.toHaveProperty("launchOffer");

    const admin = await resolvePlanEntitlements(account({ isAdmin: true }));
    expect(admin.plan).toBe("analyse");
    expect(admin).not.toHaveProperty("launchOffer");
  });

  it("garde les informations de paiement d'un ancien abonné pour que le portail reste accessible", async () => {
    const ended = new Date(Date.now() - 40 * 86_400_000).toISOString();
    const plan = await resolvePlanEntitlements(
      account({
        subscription: {
          plan_code: "analyse",
          status: "past_due",
          current_period_end: ended,
          stripe_customer_id: "cus_1",
        },
      }),
    );
    expect(plan.plan).toBe("decouverte");
    expect(plan.billing).toMatchObject({
      status: "past_due",
      hasStripeCustomer: true,
      hasStripeSubscription: false,
    });
    expect(plan.currentPeriodEnd).toBe(ended);
  });

  describe("abonnement suspendu pendant la contestation d'un paiement", () => {
    const periodEnd = new Date(Date.now() + 20 * 86_400_000).toISOString();
    const subscriptionRow = (overrides: Partial<NonNullable<Subscription>> = {}): Subscription => ({
      plan_code: "analyse",
      status: "paused",
      current_period_end: periodEnd,
      stripe_customer_id: "cus_1",
      stripe_subscription_id: "sub_1",
      metadata: { [SUBSCRIPTION_DISPUTE_PAUSE_METADATA_KEY]: "dp_1" },
      ...overrides,
    });
    const resolve = async (subscription: Subscription) =>
      (await resolvePlanEntitlements(account({ subscription }))).billing;

    it("le dit au navigateur par un booléen seul, sans l'identifiant du litige", async () => {
      const plan = await resolvePlanEntitlements(account({ subscription: subscriptionRow() }));
      expect(plan.billing?.suspendedByDispute).toBe(true);
      // Tout ce que le navigateur reçoit des droits, pas seulement `billing`.
      expect(JSON.stringify(plan)).not.toContain("dp_1");
    });

    it("ne dit rien d'une suspension sans repère de litige (posée à la main, impayé)", async () => {
      for (const value of [undefined, null, ""]) {
        const metadata = { [SUBSCRIPTION_DISPUTE_PAUSE_METADATA_KEY]: value };
        expect((await resolve(subscriptionRow({ metadata })))?.suspendedByDispute).toBe(false);
      }
    });

    it("ne dit rien d'un abonnement qui n'est plus en pause, même si le repère reste", async () => {
      for (const status of ["cancelled", "active", "past_due"]) {
        expect((await resolve(subscriptionRow({ status })))?.suspendedByDispute).toBe(false);
      }
    });
  });

  describe("prolongation d'essai par l'administrateur (ligne sans abonnement Stripe)", () => {
    const extensionEnd = new Date(Date.now() + 30 * 86_400_000).toISOString();
    const extensionRow = (overrides: Partial<NonNullable<Subscription>> = {}): Subscription => ({
      plan_code: "analyse",
      status: "trialing",
      current_period_end: extensionEnd,
      stripe_customer_id: null,
      stripe_subscription_id: null,
      metadata: { manual_grant: { source: "admin_trial_extension" } },
      ...overrides,
    });

    it("est traitée comme un essai : marqueur, fin de la prolongation, aucun abonnement à gérer", async () => {
      // Même un ancien client Stripe (checkout abandonné) n'ouvre ni portail ni résiliation.
      const plan = await resolvePlanEntitlements(
        account({ hasProfile: true, subscription: extensionRow({ stripe_customer_id: "cus_1" }) }),
      );
      expect(plan).toMatchObject({
        plan: "analyse",
        hasAnalysisAccess: true,
        launchOffer: true,
        trialExtension: true,
        trialEndsAt: extensionEnd,
        currentPeriodEnd: extensionEnd,
        billing: {
          status: "trialing",
          hasStripeCustomer: false,
          hasStripeSubscription: false,
          graceEndsAt: null,
          suspendedByDispute: false,
        },
      });
      expect(plan.limits).toEqual(PLAN_LIMITS.analyse);
      expect(hasStandingAnalysisAccess(plan)).toBe(false);
    });

    it("redevient Découverte à son terme, avec la date de fin de la prolongation", async () => {
      const extensionEnded = new Date(Date.now() - 2 * 86_400_000).toISOString();
      const plan = await resolvePlanEntitlements(
        account({
          hasProfile: true,
          subscription: extensionRow({ current_period_end: extensionEnded }),
        }),
      );
      expect(plan).toMatchObject({ plan: "decouverte", trialEndedAt: extensionEnded });
      expect(plan).not.toHaveProperty("launchOffer");
      expect(plan).not.toHaveProperty("trialExtension");
    });

    it("reste un abonnement ordinaire dès qu'un abonnement Stripe est rattaché", async () => {
      const plan = await resolvePlanEntitlements(
        account({
          hasProfile: true,
          subscription: extensionRow({
            status: "active",
            stripe_customer_id: "cus_1",
            stripe_subscription_id: "sub_1",
          }),
        }),
      );
      expect(plan.plan).toBe("analyse");
      expect(plan).not.toHaveProperty("launchOffer");
      expect(plan.billing).toMatchObject({ hasStripeCustomer: true, hasStripeSubscription: true });
      expect(hasStandingAnalysisAccess(plan)).toBe(true);
    });

    it("ne confond pas une attribution manuelle ordinaire avec un essai", async () => {
      const plan = await resolvePlanEntitlements(
        account({
          hasProfile: true,
          subscription: extensionRow({
            status: "active",
            metadata: { manual_grant: { source: "admin" } },
          }),
        }),
      );
      expect(plan).not.toHaveProperty("launchOffer");
      expect(hasStandingAnalysisAccess(plan)).toBe(true);
    });
  });
});

describe("liens de partage d'un compte gratuit", () => {
  beforeEach(() => {
    mocks.adminRows.mockReset();
    mocks.adminRows.mockImplementation((table: string) =>
      table === "user_profiles" ? { account_tier: "free", user_role: "user" } : null,
    );
  });

  it("sont fermés sans abonnement en cours", async () => {
    await expect(shareOwnerKeepsSavedReports("user-1")).resolves.toBe(false);
  });

  it("sont ouverts pendant un abonnement ou un essai prolongé", async () => {
    mocks.adminRows.mockImplementation((table: string) =>
      table === "user_profiles"
        ? { account_tier: "free", user_role: "user" }
        : { plan_code: "analyse", status: "trialing", current_period_end: soon },
    );
    await expect(shareOwnerKeepsSavedReports("user-1")).resolves.toBe(true);
  });

  it("ne sont pas ouverts à un propriétaire sans profil", async () => {
    mocks.adminRows.mockReturnValue(null);
    await expect(shareOwnerKeepsSavedReports("user-1")).resolves.toBe(false);
  });
});

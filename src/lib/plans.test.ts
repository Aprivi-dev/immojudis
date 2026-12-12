import { describe, expect, it } from "vitest";
import {
  featureIncluded,
  apiAccessAllowed,
  hasLiveStripeSubscription,
  hasStandingAnalysisAccess,
  isPlanPeriodActive,
  isTrialExtensionRow,
  pastDueGraceEnd,
  normalizePlanCode,
  PLAN_FEATURES,
  PLAN_LABELS,
  PLAN_LIMITS,
  SALE_UNLOCK_FEATURES,
  isSaleUnlockFeature,
} from "@/lib/plans";
import { PLAN_LIMITS as LIGHT_PLAN_LIMITS } from "@/lib/plan-limits";

describe("plan matrix", () => {
  it("exposes exactly Découverte and Analyse while folding legacy plans into Analyse", () => {
    expect(Object.keys(PLAN_LABELS)).toEqual(["decouverte", "analyse"]);
    expect(normalizePlanCode("investisseur")).toBe("analyse");
    expect(normalizePlanCode("analyse")).toBe("analyse");
    expect(normalizePlanCode("unknown")).toBe("decouverte");
  });

  it("keeps premium features locked while exposing lawyer discovery and one comparison", () => {
    const unexpectedlyUnlocked = Object.entries(PLAN_FEATURES.decouverte)
      .filter(
        (feature) =>
          ![
            "sales.filters",
            "alerts.advanced",
            "alerts.watchedZones",
            "sales.favorites",
            "sales.multiPropertyAnalysis",
            "lawyers.directory",
            // Public open data (Météo-France), read from local tables at no cost.
            "property.weatherHistory",
          ].includes(feature[0]),
      )
      .filter(([, access]) => access !== "locked");

    expect(unexpectedlyUnlocked).toEqual([]);
    expect(featureIncluded("decouverte", "lawyers.directory")).toBe(true);
    expect(PLAN_FEATURES.decouverte["sales.multiPropertyAnalysis"]).toBe("limited");
    expect(featureIncluded("decouverte", "lawyers.referrals")).toBe(false);
    expect(featureIncluded("decouverte", "property.outcomeGraph")).toBe(false);
    expect(featureIncluded("decouverte", "property.weatherHistory")).toBe(true);
    expect(PLAN_LIMITS.decouverte.propertyReportsPerMonth).toBe(0);
    expect(PLAN_LIMITS.decouverte.pdfExportsPerMonth).toBe(0);
    expect(PLAN_LIMITS.decouverte.favoriteSales).toBe(10);
    expect(PLAN_LIMITS.decouverte.saleAnalysisSets).toBe(1);
    expect(PLAN_LIMITS.decouverte.saleAnalysisItems).toBe(3);
  });

  it("lit les chiffres des offres à une seule source, ré-exportée par plans.ts", () => {
    expect(PLAN_LIMITS).toBe(LIGHT_PLAN_LIMITS);
    expect(Object.keys(LIGHT_PLAN_LIMITS)).toEqual(Object.keys(PLAN_LABELS));
  });

  it("grants a single sale unlock in all to Découverte, none to count for Analyse", () => {
    expect(PLAN_LIMITS.decouverte.saleUnlocks).toBe(1);
    expect(PLAN_LIMITS.analyse.saleUnlocks).toBeNull();
  });

  it("opens the whole Analyse offer of the sale page, for the unlocked sale", () => {
    expect([...SALE_UNLOCK_FEATURES].sort()).toEqual([
      "property.activeComparables",
      "property.advancedBidScenarios",
      "property.bidCeiling",
      "property.cadastralAnalysis",
      "property.documentReading",
      "property.nearbyServices",
      "property.neighborhoodAnalysis",
      "property.outcomeGraph",
      "property.pdfExport",
      "property.reportEditing",
      "property.saleHistory",
      "property.savedReports",
      "property.soldComparables",
      "property.streetFacade",
      "property.urbanPlanning",
      "property.valueEstimate",
      "sales.statistics",
      // Réponses de « Ma liste pour la visite » (décision du propriétaire du 12/12/2026, CGU art. 2).
      "workspace.visitChecks",
    ]);
  });

  it("opens by unlock only the listed rights, which stay locked in the Découverte matrix", () => {
    for (const feature of SALE_UNLOCK_FEATURES) {
      expect(featureIncluded("decouverte", feature)).toBe(false);
      expect(isSaleUnlockFeature(feature)).toBe(true);
    }
    // What stays with the subscription: other sales, the DPE explorer, alerts, CSV, favourites,
    // lawyer referrals. Sharing a report by link is checked on the offer alone.
    for (const feature of [
      "dpe.latest",
      "dpe.filters",
      "dpe.map",
      "sales.csvExport",
      "sales.favorites",
      "sales.multiPropertyAnalysis",
      "alerts.advanced",
      "alerts.realtimeChanges",
      "alerts.watchedZones",
      "data.onDemandRefresh",
      "workspace.collaboration",
      "workspace.audienceTracking",
      "sales.apiAccess",
      "lawyers.referrals",
    ] as const) {
      expect(isSaleUnlockFeature(feature)).toBe(false);
    }
  });

  it("unlocks every analysis capability for Analyse, except the API keys and collaborators removed by n° 97", () => {
    const locked = Object.entries(PLAN_FEATURES.analyse)
      .filter(([, access]) => access !== "included")
      .map(([feature]) => feature)
      .sort();
    // Aucun écran ne présente les clés d'API ni la collaboration : ils ne font plus partie de l'offre.
    expect(locked).toEqual(["sales.apiAccess", "workspace.collaboration"]);
    expect(featureIncluded("analyse", "property.valueEstimate")).toBe(true);
    expect(featureIncluded("analyse", "alerts.realtimeChanges")).toBe(true);
    expect(featureIncluded("analyse", "property.outcomeGraph")).toBe(true);
    expect(featureIncluded("analyse", "property.weatherHistory")).toBe(true);
    expect(featureIncluded("analyse", "sales.apiAccess")).toBe(false);
    expect(featureIncluded("analyse", "workspace.collaboration")).toBe(false);
    expect(PLAN_LIMITS.analyse.apiKeys).toBe(0);
    expect(PLAN_LIMITS.analyse.workspaceCollaborators).toBe(0);
    // Un droit retiré n'a pas de quota : les limites suivent la matrice.
    expect(PLAN_LIMITS.decouverte.apiKeys).toBe(0);
    expect(PLAN_LIMITS.decouverte.workspaceCollaborators).toBe(0);
  });

  it("reserves the API keys and the sales feed to administrators, whatever the key's own rights", () => {
    expect(apiAccessAllowed({ isAdmin: true }, "analyse")).toBe(true);
    // Session : le seul rôle « admin » du profil ne suffit pas (isAdmin impose aal2).
    expect(apiAccessAllowed({ isAdmin: false, userRole: "admin" }, "analyse")).toBe(false);
    expect(apiAccessAllowed({ isAdmin: false, userRole: "admin", claims: {} }, "analyse")).toBe(
      false,
    );
    // Une clé d'API ne porte jamais isAdmin : le rôle de son titulaire compte.
    const key = { api_key_id: "key-1" };
    expect(apiAccessAllowed({ isAdmin: false, userRole: "admin", claims: key }, "analyse")).toBe(
      true,
    );
    expect(apiAccessAllowed({ isAdmin: false, userRole: "user", claims: key }, "analyse")).toBe(
      false,
    );
    expect(apiAccessAllowed({}, "decouverte")).toBe(false);
  });

  it("expires paid access at the end of its 30-day period", () => {
    const now = new Date("2026-07-10T10:00:00.000Z");
    expect(isPlanPeriodActive("active", "2026-07-11T10:00:00.000Z", now)).toBe(true);
    expect(isPlanPeriodActive("active", "2026-07-09T10:00:00.000Z", now)).toBe(false);
    expect(isPlanPeriodActive("expired", "2026-07-11T10:00:00.000Z", now)).toBe(false);
    // Sans fin de période, aucun accès (miroir de app_private.subscription_grants_access).
    expect(isPlanPeriodActive("active", null, now)).toBe(false);
    expect(isPlanPeriodActive("trialing", null, now)).toBe(false);
    expect(isPlanPeriodActive("active", "", now)).toBe(false);
  });

  it("keeps access for seven days after a failed renewal, then stops", () => {
    const now = new Date("2026-07-10T10:00:00.000Z");
    // The paid period ended three days ago: still inside the grace period.
    expect(isPlanPeriodActive("past_due", "2026-07-07T10:00:00.000Z", now)).toBe(true);
    // Eight days ago: grace over.
    expect(isPlanPeriodActive("past_due", "2026-07-02T10:00:00.000Z", now)).toBe(false);
    // Without a known period end there is nothing to anchor the grace on.
    expect(isPlanPeriodActive("past_due", null, now)).toBe(false);
    expect(isPlanPeriodActive("cancelled", "2026-07-11T10:00:00.000Z", now)).toBe(false);
    expect(isPlanPeriodActive("paused", "2026-07-11T10:00:00.000Z", now)).toBe(false);
  });

  it("computes when the grace period ends", () => {
    expect(pastDueGraceEnd("2026-07-01T00:00:00.000Z")).toBe("2026-07-08T00:00:00.000Z");
    expect(pastDueGraceEnd(null)).toBeNull();
    expect(pastDueGraceEnd("not a date")).toBeNull();
  });

  it("sees a real Stripe subscription, not a customer left by an abandoned checkout", () => {
    const periodEnd = "2026-11-01T00:00:00.000Z";
    // Abandoned checkout: customer and reservation row (active, no period end).
    expect(hasLiveStripeSubscription({ status: "active", hasStripeCustomer: true }, null)).toBe(
      false,
    );
    expect(hasLiveStripeSubscription({ status: null, hasStripeCustomer: true }, null)).toBe(false);
    // Cancelled or expired subscriptions can be bought again.
    expect(
      hasLiveStripeSubscription({ status: "cancelled", hasStripeCustomer: true }, periodEnd),
    ).toBe(false);
    expect(
      hasLiveStripeSubscription({ status: "expired", hasStripeCustomer: true }, periodEnd),
    ).toBe(false);
    for (const status of ["past_due", "paused", "trialing", "active"] as const) {
      expect(hasLiveStripeSubscription({ status, hasStripeCustomer: true }, periodEnd)).toBe(true);
    }
    expect(
      hasLiveStripeSubscription({ status: "active", hasStripeCustomer: false }, periodEnd),
    ).toBe(false);
    expect(hasLiveStripeSubscription(undefined, periodEnd)).toBe(false);
  });
});

describe("hasStandingAnalysisAccess", () => {
  it("accepts an Analyse plan that does not come from the launch offer", () => {
    expect(hasStandingAnalysisAccess({ hasAnalysisAccess: true })).toBe(true);
  });

  it("refuses the launch offer, a free account and a missing plan", () => {
    expect(hasStandingAnalysisAccess({ hasAnalysisAccess: true, launchOffer: true })).toBe(false);
    expect(hasStandingAnalysisAccess({ hasAnalysisAccess: false })).toBe(false);
    expect(hasStandingAnalysisAccess(null)).toBe(false);
    expect(hasStandingAnalysisAccess(undefined)).toBe(false);
  });
});

describe("isTrialExtensionRow", () => {
  const grant = (source: string) => ({ manual_grant: { source } });

  it("reconnaît une prolongation d'essai sans abonnement Stripe", () => {
    expect(
      isTrialExtensionRow({
        stripe_subscription_id: null,
        metadata: grant("admin_trial_extension"),
      }),
    ).toBe(true);
    expect(isTrialExtensionRow({ metadata: grant("admin_trial_extension") })).toBe(true);
  });

  it("n'y voit ni un abonnement Stripe, ni une attribution ordinaire, ni une ligne vide", () => {
    expect(
      isTrialExtensionRow({
        stripe_subscription_id: "sub_1",
        metadata: grant("admin_trial_extension"),
      }),
    ).toBe(false);
    expect(isTrialExtensionRow({ metadata: grant("admin") })).toBe(false);
    expect(isTrialExtensionRow({ metadata: {} })).toBe(false);
    expect(isTrialExtensionRow({ metadata: [] })).toBe(false);
    expect(isTrialExtensionRow({ metadata: { manual_grant: "admin_trial_extension" } })).toBe(
      false,
    );
    expect(isTrialExtensionRow(null)).toBe(false);
  });

  it("n'est pas un droit durable : la prolongation est un essai", () => {
    expect(hasStandingAnalysisAccess({ hasAnalysisAccess: true, launchOffer: true })).toBe(false);
  });
});

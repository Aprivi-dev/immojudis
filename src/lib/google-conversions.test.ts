// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@vercel/analytics", () => ({ track: vi.fn() }));

import { setAnalyticsConsent } from "./analytics-consent";
import { setAudienceOptOut } from "./audience-opt-out";
import { deliverGoogleConversions, type GoogleConversion } from "./google-conversions";
import { trackProductEvent } from "./product-events";

/** Ce que Google Analytics recevrait si la balise mesurait une page maintenant. */
function delivered(): GoogleConversion[] {
  const sent: GoogleConversion[] = [];
  deliverGoogleConversions((conversion) => sent.push(conversion))();
  return sent;
}

beforeEach(() => {
  vi.stubEnv("NODE_ENV", "production");
  window.localStorage.clear();
  setAudienceOptOut(false);
  setAnalyticsConsent("granted");
  delivered();
});

afterEach(() => vi.unstubAllEnvs());

describe("conversions Google Analytics", () => {
  it("garde l'inscription, l'alerte, le clic d'achat et le paiement jusqu'à la page mesurée suivante, une seule fois", () => {
    trackProductEvent("signup_confirmed");
    trackProductEvent("alert_created", { email_consent: true, surface: "tribunal" });
    trackProductEvent("buy_clicked", { product: "unit" });
    trackProductEvent("checkout_returned", { status: "success", product: "subscription" });

    expect(delivered()).toEqual([
      { name: "sign_up" },
      { name: "alert_created" },
      { name: "buy_clicked", product: "unit" },
      { name: "purchase", product: "subscription" },
    ]);
    expect(delivered()).toEqual([]);
  });

  it("transmet aussitôt une conversion tant que la page est mesurée", () => {
    const send = vi.fn();
    const stop = deliverGoogleConversions(send);
    trackProductEvent("signup_confirmed");
    expect(send).toHaveBeenCalledExactlyOnceWith({ name: "sign_up" });

    stop();
    trackProductEvent("alert_created", { email_consent: false });
    expect(send).toHaveBeenCalledTimes(1);
    expect(delivered()).toEqual([{ name: "alert_created" }]);
  });

  it("ne compte ni un paiement annulé, ni le reste du parcours", () => {
    trackProductEvent("checkout_returned", { status: "cancelled", product: "unit" });
    trackProductEvent("signup_submitted", { entry: "direct" });
    trackProductEvent("prices_viewed", { spent: true });
    expect(delivered()).toEqual([]);
  });

  it("ne transmet jamais une valeur hors de la liste fermée", () => {
    // @ts-expect-error Une vente ne se glisse pas à la place du type d'achat.
    trackProductEvent("buy_clicked", { product: "vente-1234", sale: "1234" });
    expect(JSON.stringify(delivered())).not.toContain("1234");
  });

  it("ne retient rien sans accord, même si l'accord vient ensuite", () => {
    setAnalyticsConsent("denied");
    trackProductEvent("signup_confirmed");
    window.localStorage.clear();
    trackProductEvent("signup_confirmed");
    setAnalyticsConsent("granted");
    expect(delivered()).toEqual([]);
  });

  it.each([
    ["le retrait de l'accord", () => setAnalyticsConsent("denied")],
    ["l'opposition à la mesure d'audience", () => setAudienceOptOut(true)],
  ])("%s efface les conversions en attente", (_, withdraw) => {
    trackProductEvent("signup_confirmed");
    withdraw();
    setAudienceOptOut(false);
    setAnalyticsConsent("granted");
    expect(delivered()).toEqual([]);
  });
});

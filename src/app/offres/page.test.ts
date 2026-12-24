import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  readiness: vi.fn(),
  saleUnlockOpen: vi.fn(() => false),
  offersPage: vi.fn(() => null),
}));
vi.mock("@/lib/analysis-checkout-readiness", () => ({
  analysisCheckoutReadiness: mocks.readiness,
}));
vi.mock("@/lib/sale-unlock-checkout-readiness", () => ({
  saleUnlockCheckoutReadiness: () => ({ open: mocks.saleUnlockOpen() }),
}));
vi.mock("@/lib/launch-offer.server", () => ({
  readLaunchOfferState: async () => ({ active: true, degraded: false }),
}));
vi.mock("./offers-page", () => ({ OffersPage: mocks.offersPage }));

import { isValidElement, type ReactNode } from "react";
import { SALE_UNLOCK_PRICE_CENTS, SALE_UNLOCK_PRICE_LABEL } from "@/lib/analysis-offer";
import Page, { generateMetadata } from "./page";

/** Les props de l'élément `OffersPage` dans l'arbre rendu par la page. */
function offersPageProps(node: ReactNode): Record<string, unknown> | null {
  if (!isValidElement<{ children?: ReactNode }>(node)) {
    if (!Array.isArray(node)) return null;
    for (const child of node) {
      const found = offersPageProps(child);
      if (found) return found;
    }
    return null;
  }
  if (node.type === mocks.offersPage) return node.props as Record<string, unknown>;
  return offersPageProps(node.props.children);
}

const readiness = (open: boolean, missing: string[] = []) => ({
  open,
  missing,
  launchOfferActive: false,
});

describe("métadonnées de /offres", () => {
  beforeEach(() => {
    mocks.readiness.mockReturnValue(readiness(true));
  });

  it("n'annonce aucun prix tant que les paiements ne sont pas ouverts", () => {
    mocks.readiness.mockReturnValue(readiness(false, ["STRIPE_ANALYSIS_PRICE_ID"]));
    const description = String(generateMetadata().description);
    expect(description).toBe(
      "Découverte est gratuite. L’offre Analyse (enchère ou offre plafond, alertes quotidiennes, comparables) n’est pas encore ouverte à la souscription.",
    );
    expect(description).not.toMatch(/€|TTC|\d/);
    expect(description.length).toBeLessThanOrEqual(160);
  });

  it("utilise la même règle d'ouverture que le checkout (secret de webhook compris)", () => {
    mocks.readiness.mockReturnValue(readiness(false, ["STRIPE_WEBHOOK_SECRET"]));
    expect(String(generateMetadata().description)).toContain(
      "n’est pas encore ouverte à la souscription",
    );
    expect(mocks.readiness).toHaveBeenCalled();
  });

  it("reprend le libellé public quand l'offre est ouverte", () => {
    vi.stubEnv("NEXT_PUBLIC_ANALYSIS_OFFER_LABEL", "");
    const description = String(generateMetadata().description);
    expect(description).toContain("59 € TTC / mois");
    expect(description.length).toBeLessThanOrEqual(160);
    vi.unstubAllEnvs();
  });

  it("suit l'interrupteur par régime pour le terme du plafond", () => {
    mocks.readiness.mockReturnValue(readiness(false, ["STRIPE_ANALYSIS_PRICE_ID"]));
    vi.stubEnv("CEILING_FEE_REGIMES_OPEN", "tribunal");
    expect(String(generateMetadata().description)).toContain("(enchère plafond, alertes");
    vi.stubEnv("CEILING_FEE_REGIMES_OPEN", "tribunal,notary_online");
    expect(String(generateMetadata().description)).toContain("(enchère ou offre plafond, alertes");
    vi.unstubAllEnvs();
  });

  it("passe les contenus fixes calculés pour les régimes qu'elle transmet à la page", async () => {
    mocks.readiness.mockReturnValue(readiness(false));
    vi.stubEnv("CEILING_FEE_REGIMES_OPEN", "tribunal");
    const props = offersPageProps(await Page());
    vi.unstubAllEnvs();
    const content = props?.content as {
      openFeeRegimes: readonly string[];
      benefits: { title: string }[];
      unlockedItems: string;
    };
    expect(content.openFeeRegimes).toEqual(["tribunal"]);
    expect(content.benefits[0]?.title).toBe("Une enchère plafond chiffrée");
    expect(content.unlockedItems).toContain("l’enchère plafond");
    expect(content.unlockedItems).not.toContain("offre plafond");
  });

  it("transmet le prix de l'achat à l'unité seulement quand le checkout l'ouvre", async () => {
    mocks.readiness.mockReturnValue(readiness(true));
    expect(offersPageProps(await Page())?.initialSalePurchase).toBeNull();
    mocks.saleUnlockOpen.mockReturnValueOnce(true);
    expect(offersPageProps(await Page())?.initialSalePurchase).toEqual({
      label: SALE_UNLOCK_PRICE_LABEL,
      amountCents: SALE_UNLOCK_PRICE_CENTS,
    });
  });

  it("garde le canonical et le titre", () => {
    mocks.readiness.mockReturnValue(readiness(false));
    const metadata = generateMetadata();
    expect(metadata.alternates?.canonical).toBe("/offres");
    expect(metadata.title).toBe("Offres Découverte et Analyse");
  });
});

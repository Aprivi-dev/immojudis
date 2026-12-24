import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToString } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

// Rendu serveur de /offres (renderToString, sans effets ni navigateur) avec le VRAI fournisseur de
// l'état de l'essai : ce que lit un robot ou une connexion lente, avant tout JavaScript.
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: null, loading: false }) }));
vi.mock("@/lib/client-billing", () => ({
  fetchBillingOffer: vi.fn(),
  fetchLaunchOffer: vi.fn(),
}));
vi.mock("@/components/BillingActions", () => ({ BillingActions: () => <button>Actions</button> }));

import { LaunchOfferProvider } from "@/components/LaunchOfferProvider";
import { offersFixedContent } from "./offers-fixed-content";
import { OffersPage } from "./offers-page";

/** Texte hors balises, entités courantes décodées. */
function visibleText(markup: string): string {
  let text = "";
  let inTag = false;
  for (const char of markup) {
    if (char === "<") inTag = true;
    else if (char === ">") inTag = false;
    else if (!inTag) text += char;
  }
  return text
    .replaceAll("&#x27;", "’")
    .replaceAll("&#39;", "’")
    .replaceAll("&amp;", "&")
    .replace(/\s+/g, " ");
}

function render({
  trialOpen,
  subscriptionOpen,
  salePurchase,
}: {
  trialOpen?: boolean;
  subscriptionOpen?: boolean;
  salePurchase?: { label: string; amountCents: number } | null;
}) {
  const markup = renderToString(
    <QueryClientProvider client={new QueryClient()}>
      <LaunchOfferProvider initialActive={trialOpen}>
        <OffersPage
          content={offersFixedContent()}
          initialSubscriptionOpen={subscriptionOpen}
          initialSalePurchase={salePurchase}
        />
      </LaunchOfferProvider>
    </QueryClientProvider>,
  );
  return { markup, text: visibleText(markup) };
}

describe("/offres : rendu serveur", () => {
  it("essai ouvert : la FAQ répond oui et le bandeau de l'essai est dans le HTML", () => {
    const { markup, text } = render({ trialOpen: true, subscriptionOpen: false });
    expect(text).toContain("Oui. Une fois votre adresse email confirmée");
    expect(text).not.toContain("Non. Le catalogue reste accessible");
    expect(markup).toContain('data-testid="launch-offer-banner"');
    expect(markup).not.toContain("launch-offer-banner-placeholder");
  });

  it("essai fermé, lu : la FAQ dit qu'il n'y en a pas, sans bandeau", () => {
    const { markup, text } = render({ trialOpen: false, subscriptionOpen: false });
    expect(text).toContain("Non. Le catalogue reste accessible gratuitement");
    expect(markup).not.toContain("launch-offer-banner");
  });

  it("état de l'essai non lu : jamais « Non », une réponse vraie dans les deux états", () => {
    const { markup, text } = render({ trialOpen: undefined, subscriptionOpen: false });
    expect(text).not.toContain("Non. Le catalogue reste accessible");
    expect(text).toContain(
      "Un essai gratuit de 7 jours, sans carte bancaire, est proposé à l’inscription tant que l’essai est ouvert",
    );
    // L'emplacement réservé remplace le bandeau, sans rien annoncer.
    expect(markup).toContain("launch-offer-banner-placeholder");
    expect(markup).not.toContain('data-testid="launch-offer-banner"');
  });

  it("souscription fermée : « tarif prévu, pas encore souscriptible » est dans le HTML serveur", () => {
    const { markup, text } = render({ trialOpen: true, subscriptionOpen: false });
    expect(markup).toContain('data-testid="price-note"');
    expect(text).toContain("Tarif prévu, pas encore souscriptible");
    expect(text).toContain("Analyse : tarif prévu 59 € TTC / mois, pas encore souscriptible.");
    expect(text).toContain(
      "Quand l’abonnement sera ouvert, les règles prévues sont les suivantes.",
    );
    expect(text).not.toContain("Analyse coûte");
    expect(text).not.toContain(
      "Les conditions de souscription s’affichent une fois l’offre chargée",
    );
  });

  it("souscription ouverte : le prix est dit sans la mention de tarif prévu", () => {
    const { markup, text } = render({ trialOpen: true, subscriptionOpen: true });
    expect(text).toContain(
      "Analyse est un abonnement à 59 € TTC / mois, prélevé automatiquement chaque mois jusqu’à résiliation, résiliable à tout moment.",
    );
    expect(markup).not.toContain('data-testid="price-note"');
    expect(text).not.toContain("pas encore souscriptible");
  });

  it("achat à l'unité ouvert : son prix est dans le HTML serveur ; fermé, la page n'en dit rien", () => {
    const open = render({
      trialOpen: false,
      subscriptionOpen: true,
      salePurchase: { label: "19 € TTC", amountCents: 1900 },
    });
    expect(open.markup).toContain('data-testid="offers-sale-purchase-note"');
    expect(open.text).toContain("Vente supplémentaire à l’unité : 19 € TTC");
    const closed = render({ trialOpen: false, subscriptionOpen: true, salePurchase: null });
    expect(closed.markup).not.toContain("offers-sale-purchase");
  });

  it("souscription non connue du serveur : ne dit ni « coûte » ni « pas encore souscriptible »", () => {
    const { text } = render({ trialOpen: true, subscriptionOpen: undefined });
    expect(text).toContain("Les conditions de souscription s’affichent une fois l’offre chargée.");
    expect(text).not.toContain("Analyse coûte");
    expect(text).not.toContain("pas encore souscriptible");
  });
});

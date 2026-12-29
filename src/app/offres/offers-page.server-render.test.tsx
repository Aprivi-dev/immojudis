import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToString } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

// Rendu serveur de /offres (renderToString, sans effets ni navigateur) : ce que lit un robot ou une
// connexion lente, avant tout JavaScript.
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: null, loading: false }) }));
vi.mock("@/lib/client-billing", () => ({
  fetchBillingOffer: vi.fn(),
}));
vi.mock("@/components/BillingActions", () => ({ BillingActions: () => <button>Actions</button> }));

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
  subscriptionOpen,
  salePurchase,
}: {
  subscriptionOpen?: boolean;
  salePurchase?: { label: string; amountCents: number } | null;
}) {
  const markup = renderToString(
    <QueryClientProvider client={new QueryClient()}>
      <OffersPage
        content={offersFixedContent()}
        initialSubscriptionOpen={subscriptionOpen}
        initialSalePurchase={salePurchase}
      />
    </QueryClientProvider>,
  );
  return { markup, text: visibleText(markup) };
}

describe("/offres : rendu serveur", () => {
  it("la FAQ dit qu'il n'y a pas d'essai gratuit", () => {
    const { text } = render({ subscriptionOpen: false });
    expect(text).toContain("Non. Le catalogue reste accessible gratuitement");
  });

  it("souscription fermée : « tarif prévu, pas encore souscriptible » est dans le HTML serveur", () => {
    const { markup, text } = render({ subscriptionOpen: false });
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
    const { markup, text } = render({ subscriptionOpen: true });
    expect(text).toContain(
      "Analyse est un abonnement à 59 € TTC / mois, prélevé automatiquement chaque mois jusqu’à résiliation, résiliable à tout moment.",
    );
    expect(markup).not.toContain('data-testid="price-note"');
    expect(text).not.toContain("pas encore souscriptible");
  });

  it("achat à l'unité ouvert : son prix est dans le HTML serveur ; fermé, la page n'en dit rien", () => {
    const open = render({
      subscriptionOpen: true,
      salePurchase: { label: "19 € TTC", amountCents: 1900 },
    });
    expect(open.markup).toContain('data-testid="offers-sale-purchase-note"');
    expect(open.text).toContain("Vente supplémentaire à l’unité : 19 € TTC");
    const closed = render({ subscriptionOpen: true, salePurchase: null });
    expect(closed.markup).not.toContain("offers-sale-purchase");
  });

  it("souscription non connue du serveur : ne dit ni « coûte » ni « pas encore souscriptible »", () => {
    const { text } = render({ subscriptionOpen: undefined });
    expect(text).toContain("Les conditions de souscription s’affichent une fois l’offre chargée.");
    expect(text).not.toContain("Analyse coûte");
    expect(text).not.toContain("pas encore souscriptible");
  });
});

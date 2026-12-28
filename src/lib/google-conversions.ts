/**
 * Conversions transmises à Google Analytics, pour savoir quels canaux amènent des inscriptions, des
 * alertes et des achats. Liste fermée, tirée des événements de `product-events.ts` : aucun autre
 * événement n'y part, et aucune conversion ne porte autre chose que le type d'achat (ni page, ni vente).
 *
 * Une conversion n'est retenue que si l'accord est déjà donné. Elle attend ensuite, en mémoire
 * seulement, que `GoogleAnalytics` mesure une page : la balise n'est jamais montée sur `/login`, où se
 * confirment des inscriptions, et n'est pas encore chargée au retour d'un paiement. Le retrait de
 * l'accord vide l'attente.
 *
 * Aucun montant n'est transmis : l'abonnement peut déduire des achats à l'unité, et seul Stripe
 * connaît la somme payée.
 */

import {
  getGoogleAnalyticsState,
  subscribeGoogleAnalyticsState,
} from "@/lib/google-analytics-state";
import type {
  ProductEventName,
  ProductEventProperties,
  PurchaseProduct,
} from "@/lib/product-events";

export type GoogleConversion =
  | { name: "sign_up" | "alert_created" }
  | { name: "buy_clicked" | "purchase"; product: PurchaseProduct };

type Deliver = (conversion: GoogleConversion) => void;

let pending: GoogleConversion[] = [];
let deliver: Deliver | null = null;
let watchingConsent = false;

const CONVERSIONS: {
  [N in ProductEventName]?: (properties: ProductEventProperties[N]) => GoogleConversion | null;
} = {
  // Le compte confirmé, pas le formulaire envoyé.
  signup_confirmed: () => ({ name: "sign_up" }),
  alert_created: () => ({ name: "alert_created" }),
  buy_clicked: ({ product }) => ({ name: "buy_clicked", product }),
  checkout_returned: ({ status, product }) =>
    status === "success" ? { name: "purchase", product } : null,
};

function watchConsent(): void {
  if (watchingConsent) return;
  watchingConsent = true;
  subscribeGoogleAnalyticsState(() => {
    if (getGoogleAnalyticsState() !== "granted") pending = [];
  });
}

/** Appelé par `trackProductEvent` pour chaque événement du parcours. */
export function recordGoogleConversion<N extends ProductEventName>(
  name: N,
  properties: ProductEventProperties[N],
): void {
  const conversion = CONVERSIONS[name]?.(properties);
  if (!conversion || getGoogleAnalyticsState() !== "granted") return;
  if (deliver) {
    deliver(conversion);
    return;
  }
  watchConsent();
  pending.push(conversion);
}

/** Transmet les conversions en attente puis les suivantes, jusqu'à l'appel de la fonction rendue. */
export function deliverGoogleConversions(send: Deliver): () => void {
  deliver = send;
  pending.splice(0).forEach(send);
  return () => {
    if (deliver === send) deliver = null;
  };
}
